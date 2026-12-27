import { Router } from 'express';
import { z } from 'zod';
import type { PaymentService } from '../services/payments/payment-service';
import { PaymentError } from '../services/payments/payment-service';
import { AppError, ErrorCodes, fail, failApp, failZod } from '../errors';
import { logScope } from '../middleware/requestId';
import { actorOf, requireAuth, requirePermission } from '../middleware/auth';
import { AuditActions, recordAudit } from '../services/audit';
import { prisma } from '../db';
import { recordClient } from '../services/payment-diagnostics';
import { metaAttributionSchema, type MetaConversions } from '../services/meta';
import { assertVenueAccess, venueReadWhere } from '../services/venue-access';

const createSchema = z.object({
  ticketId: z.string().min(1),
  attribution: metaAttributionSchema,
});

const statusQuerySchema = z.object({
  token: z.string().min(1),
});

const browserEvents = {
  redirect: 'Браузер начал переход к оплате',
  redirectError: 'Ошибка перехода к оплате в браузере',
  returned: 'Открыта страница билета после возврата',
  pollError: 'Ошибка проверки результата в браузере',
  timeout: 'Браузер не дождался результата за 2 минуты',
  confirmed: 'Браузер получил подтверждение',
};
const browserReport = z.object({
  paymentId: z.string().min(1).max(128),
  token: z.string().min(1).max(256),
  event: z.enum(['redirect', 'redirectError', 'returned', 'pollError', 'timeout', 'confirmed']),
});

export function paymentsRouter(paymentService: PaymentService, metaConversions: MetaConversions): Router {
  const router = Router();

  // Untrusted browser observations. Never use these to decide the payment outcome.
  router.post('/diagnostic', async (req, res) => {
    const parsed = browserReport.safeParse(req.body);
    if (!parsed.success) return res.sendStatus(400);
    const { paymentId, token, event } = parsed.data;
    try {
      const payment = await prisma.payment.findFirst({
        where: { id: paymentId, returnToken: token }, select: { id: true },
      });
      if (payment) {
        await recordClient(req, browserEvents[event], {
          paymentId, id: 'browser-' + paymentId + '-' + event + '-' + Math.floor(Date.now() / 60000),
        });
      }
    } catch {
      console.error('[payments/diagnostic] failed to check payment');
    }
    return res.status(204).end();
  });

  router.post('/', async (req, res) => {
    const started = Date.now();
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return failZod(res, parsed.error);
    }
    try {
      const { payment, reused } = await paymentService.createPaymentForTicket(parsed.data.ticketId);
      const action = reused ? 'Повторно запрошена ссылка на оплату' : 'Получена ссылка банка';
      void recordClient(req, action + ' · ' + (Date.now() - started) + ' мс', {
        paymentId: payment.paymentId,
      });
      logScope('payments/create', reused ? 'active payment reused' : 'payment created', {
        paymentId: payment.paymentId,
        ticketId: parsed.data.ticketId,
        amount: payment.amount,
      });
      // Absent when the buyer did not consent to analytics: then nothing about them is stored.
      if (parsed.data.attribution) {
        await metaConversions.recordAttribution(payment.paymentId, {
          ...parsed.data.attribution,
          clientIp: req.ip,
          clientUserAgent: req.get('user-agent'),
        });
      }
      return res.status(201).json({ success: true, data: payment });
    } catch (err) {
      if (err instanceof PaymentError) {
        if (err.status === 409) {
          void prisma.ticket.findUnique({
            where: { id: parsed.data.ticketId }, select: { id: true, groupId: true, status: true, expiresAt: true },
          }).then(ticket => {
            if (!ticket) return;
            const expired = ticket.status === 'EXPIRED' ||
              (ticket.status === 'BOOKED' && ticket.expiresAt && ticket.expiresAt <= new Date());
            return recordClient(req, expired ? 'Попытка оплаты после окончания брони' :
              'Оплата недоступна · ' + ticket.status + ' · ' + err.code, {
              checkoutId: ticket.groupId ?? ticket.id,
              id: 'blocked-' + ticket.id + '-' + Math.floor(Date.now() / 60000),
            });
          }).catch(() => console.error('[payments/diagnostic] failed to look up ticket'));
        }
        return fail(res, err.status, err.code, err.message);
      }
      console.error('[payments/create]', err);
      return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to create payment');
    }
  });

  // Admin: payments that took money without a confirmed booking, and refunds
  // waiting for the bank's outcome. Registered before /:id/status on purpose.
  router.get('/issues', requireAuth, requirePermission('tickets.view'), async (req, res) => {
    try {
      const actor = actorOf(req);
      const readWhere = venueReadWhere(actor);
      const venueIds = 'createdById' in readWhere
        ? (await prisma.venue.findMany({ where: readWhere, select: { id: true } })).map(v => v.id)
        : null;
      const data = await paymentService.listPaymentIssues(venueIds);
      return res.json({ success: true, data });
    } catch (err) {
      console.error('[payments/issues]', err);
      return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to load payment issues');
    }
  });

  // Admin: refund the whole remaining amount of a REQUIRES_REVIEW payment.
  router.post('/:id/refund', requireAuth, requirePermission('tickets.refund'), async (req, res) => {
    try {
      const actor = actorOf(req);
      const payment = await prisma.payment.findUnique({ where: { id: req.params.id } });
      if (!payment) {
        return fail(res, 404, ErrorCodes.PAYMENT_NOT_FOUND, 'Платёж не найден');
      }
      const ticket = await prisma.ticket.findFirst({
        where: { OR: [{ id: payment.checkoutId }, { groupId: payment.checkoutId }] },
        include: { venue: { select: { createdById: true } } },
      });
      // A payment whose tickets were deleted has no event to check: Super Admin only.
      assertVenueAccess(actor, ticket?.venue.createdById ?? null);

      const result = await paymentService.refundReviewPayment(payment.id, actor.id);
      await recordAudit({
        action: AuditActions.TICKET_REFUND,
        actor,
        req,
        resource: 'payment',
        resourceId: payment.id,
        metadata: { amount: result.amount, reason: payment.failureCode, venueId: ticket?.venueId ?? null },
      });
      return res.json({ success: true, data: result });
    } catch (err) {
      if (err instanceof PaymentError) {
        return fail(res, err.status, err.code, err.message);
      }
      if (err instanceof AppError) return failApp(res, err);
      console.error('[payments/refund]', err);
      return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Не удалось оформить возврат');
    }
  });

  // The return token is required: the payment id alone must not be enough to read
  // someone else's payment status.
  router.get('/:id/status', async (req, res) => {
    const parsed = statusQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return fail(res, 404, ErrorCodes.PAYMENT_NOT_FOUND, 'Payment not found');
    }
    try {
      const data = await paymentService.getPaymentStatus(req.params.id, parsed.data.token);
      return res.json({ success: true, data });
    } catch (err) {
      if (err instanceof PaymentError) {
        return fail(res, err.status, err.code, err.message);
      }
      console.error('[payments/status]', err);
      return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to get payment status');
    }
  });

  router.get('/return/:token', async (req, res) => {
    try {
      const redirectUrl = await paymentService.getReturnRedirect(req.params.token);
      return res.redirect(302, redirectUrl);
    } catch (err) {
      if (err instanceof PaymentError) {
        return fail(res, err.status, err.code, err.message);
      }
      console.error('[payments/return]', err);
      return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to process return');
    }
  });

  return router;
}
