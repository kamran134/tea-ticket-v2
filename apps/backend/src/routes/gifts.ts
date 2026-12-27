import { MAX_SLOTS_PER_ORDER } from '../services/cart-plan';
import { buyerFields } from '../services/buyerFields';
import { giftPdf } from '../services/gift-pdf';
import { resolveSupportEmail } from '../services/email/config';
import { Router, type RequestHandler } from 'express';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { registerRateLimit } from '../middleware/register-rate-limit';
import { prisma } from '../db';
import { requireAuth, actorOf } from '../middleware/auth';
import { ErrorCodes, fail, failZod } from '../errors';
import type { PaymentService } from '../services/payments/payment-service';

const optionSchema = z.object({
  id: z.string().optional(),
  title: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(1).max(MAX_SLOTS_PER_ORDER),
  price: z.number().positive().max(100000).multipleOf(0.01),
  days: z.number().int().min(1).max(3650).nullable(),
  until: z.string().datetime().nullable().transform(v => v ? new Date(v) : null),
  active: z.boolean(),
}).refine(v => !!v.days !== !!v.until);
const purchaseSchema = z.object({
  optionId: z.string(), ...buyerFields,
  lang: z.enum(['ru', 'en', 'az']), price: z.string(), quantity: z.number(),
  days: z.number().nullable(), until: z.string().nullable(),
});

async function catalog(deliveryReady: boolean, admin = false) {
  const enabled = (await prisma.giftSettings.findUnique({ where: { id: 1 } }))?.enabled ?? false;
  const options = (deliveryReady && enabled) || admin ? await prisma.giftOption.findMany({
    where: admin ? {} : { active: true, quantity: { lte: MAX_SLOTS_PER_ORDER }, OR: [{ until: null }, { until: { gt: new Date() } }] },
    orderBy: { quantity: 'asc' },
  }) : [];
  return { enabled, options, deliveryReady };
}

export function giftRouter(payments: PaymentService, deliveryReady: boolean) {
  const router = Router();
  const handle = (fn: RequestHandler): RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
  router.get('/', handle(async (_req, res) => res.json({ success: true, data: await catalog(deliveryReady) })));
  router.post('/buy', registerRateLimit, handle(async (req, res) => {
    const parsed = purchaseSchema.safeParse(req.body);
    if (!parsed.success) return failZod(res, parsed.error);
    const { optionId, name, phone, email, lang, price, quantity, days, until } = parsed.data;
    const option = (await catalog(deliveryReady)).options.find(o => o.id === optionId);
    if (!option || option.price.toString() !== price || quantity !== option.quantity ||
        days !== option.days || until !== (option.until?.toISOString() ?? null)) {
      return fail(res, 409, ErrorCodes.VALIDATION_ERROR, 'Условия изменились. Обновите страницу.');
    }
    const order = await prisma.giftOrder.create({ data: {
      id: 'gift_' + randomUUID(), optionId, name, phone, email, lang,
      title: option.title, quantity, price: option.price, days, until: option.until,
    } });
    const { payment } = await payments.createGiftPayment(order);
    return res.json({ success: true, data: payment });
  }));

  router.get('/pdf/:token', handle(async (req, res) => {
    const payment = await prisma.payment.findUnique({ where: { returnToken: req.params.token } });
    const order = payment?.status === 'SUCCEEDED' && payment.checkoutId.startsWith('gift_')
      ? await prisma.giftOrder.findUnique({ where: { id: payment.checkoutId } }) : null;
    if (!order?.issuedAt || order.blocked) return res.sendStatus(404);
    res.set('Cache-Control', 'private, no-store');
    return res.attachment('Bir-Manat-Gift.pdf').send(await giftPdf(order, resolveSupportEmail()));
  }));

  router.use('/admin', requireAuth, (req, res, next) => {
    if (!actorOf(req).isSuperAdmin) return fail(res, 403, ErrorCodes.FORBIDDEN, 'Нет доступа');
    next();
  });
  router.get('/admin', handle(async (_req, res) => {
    const orders = await prisma.giftOrder.findMany({ where: { issuedAt: { not: null } }, orderBy: { issuedAt: 'desc' } });
    const jobs = await prisma.emailJob.findMany({
      where: { type: 'GIFT_CERTIFICATE', checkoutId: { in: orders.map(o => o.id) } },
      select: { checkoutId: true, status: true },
    });
    const status = new Map(jobs.map(j => [j.checkoutId, j.status]));
    return res.json({ success: true, data: {
      ...await catalog(deliveryReady, true), orders: orders.map(o => ({ ...o, delivery: status.get(o.id) })),
    } });
  }));
  router.post('/admin/settings', handle(async (req, res) => {
    const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return failZod(res, parsed.error);
    const data = await prisma.giftSettings.upsert({ where: { id: 1 }, create: parsed.data, update: parsed.data });
    return res.json({ success: true, data });
  }));
  router.post('/admin/options', handle(async (req, res) => {
    const parsed = optionSchema.safeParse(req.body);
    if (!parsed.success) return failZod(res, parsed.error);
    const { id, ...values } = parsed.data;
    const data = id ? await prisma.giftOption.update({ where: { id }, data: values })
      : await prisma.giftOption.create({ data: values });
    return res.json({ success: true, data });
  }));
  router.post('/admin/orders', handle(async (req, res) => {
    const parsed = z.object({ id: z.string(), concert: z.string().trim().min(1).max(250).optional(), blocked: z.boolean().optional() }).safeParse(req.body);
    if (!parsed.success) return failZod(res, parsed.error);
    const { id, concert, blocked } = parsed.data;
    if (!concert && blocked === undefined) return fail(res, 400, ErrorCodes.VALIDATION_ERROR, 'Выберите действие');
    const result = await prisma.giftOrder.updateMany({
      where: { id, issuedAt: { not: null }, redeemedAt: null, ...(concert ? { blocked: false, until: { gt: new Date() } } : {}) },
      data: concert ? { concert, redeemedAt: new Date() } : { blocked },
    });
    if (!result.count) return fail(res, 409, ErrorCodes.VALIDATION_ERROR, 'Проверьте статус сертификата');
    return res.json({ success: true, data: result });
  }));
  return router;
}
