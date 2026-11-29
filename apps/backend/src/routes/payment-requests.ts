import { Router, type Response } from 'express';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { actorOf, requireAuth, requirePermission } from '../middleware/auth';
import { registerRateLimit } from '../middleware/register-rate-limit';
import { AppError, ErrorCodes, fail, failApp, failZod } from '../errors';
import { loadOwnedVenue } from '../services/venue-access';

const MAX_TICKETS_PER_BUYER = 10;

const createRequestSchema = z.object({
  venueId: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  phone: z.string().trim().min(7).max(20),
  quantity: z.number().int().min(1).max(MAX_TICKETS_PER_BUYER),
});

type StampField = 'buyerConfirmedAt' | 'linkOpenedAt';

/**
 * Sets a timestamp on a payment request the first time it is called. Repeat calls keep the
 * first time, so a double click or a reload does not move it.
 */
async function stampFirstTime(
  prisma: PrismaClient,
  field: StampField,
  id: string,
  res: Response,
): Promise<Response> {
  if (!id || id.length > 100) {
    return fail(res, 400, ErrorCodes.VALIDATION_ERROR, 'Invalid payment request id');
  }
  try {
    const existing = await prisma.paymentRequest.findUnique({
      where: { id },
      select: { id: true, buyerConfirmedAt: true, linkOpenedAt: true },
    });
    if (!existing) throw new AppError(ErrorCodes.NOT_FOUND, 'Payment request not found', 404);

    const current = existing[field];
    const at = current ?? new Date();
    if (!current) {
      await prisma.paymentRequest.update({ where: { id }, data: { [field]: at } });
    }
    return res.json({ success: true, data: { id, [field]: at.toISOString() } });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    console.error('[payment-requests.stamp]', field, err);
    return res.status(500).json({ success: false, error: 'Failed to record the action' });
  }
}

/**
 * Link-based checkout (PAYMENT_PROVIDER=none). Nothing is reserved: the request is stored
 * so the admin can match the buyer's receipt at the door. The buyer gets link N for N tickets.
 */
export function paymentRequestsRouter(prisma: PrismaClient): Router {
  const router = Router();

  router.post('/', registerRateLimit, async (req, res) => {
    const parsed = createRequestSchema.safeParse(req.body);
    if (!parsed.success) return failZod(res, parsed.error);
    const { venueId, name, phone, quantity } = parsed.data;

    try {
      const venue = await prisma.venue.findUnique({
        where: { id: venueId },
        select: { id: true, active: true, date: true, paymentLinks: true, linkTicketPrice: true },
      });
      if (!venue) throw new AppError(ErrorCodes.EVENT_NOT_FOUND, 'Event not found', 404);
      if (!venue.active || (venue.date !== null && venue.date.getTime() < Date.now())) {
        throw new AppError(ErrorCodes.EVENT_NOT_AVAILABLE, 'Event is not available for purchase', 409);
      }
      if (venue.paymentLinks.length === 0) {
        throw new AppError(ErrorCodes.EVENT_NOT_AVAILABLE, 'Payment links are not set up yet', 409);
      }
      if (quantity > venue.paymentLinks.length) {
        throw new AppError(
          ErrorCodes.INVALID_QUANTITY,
          `At most ${venue.paymentLinks.length} ticket(s) can be bought at once`,
          400,
        );
      }

      const unitPrice = venue.linkTicketPrice ?? new Prisma.Decimal(0);
      const amount = unitPrice.mul(quantity);

      const request = await prisma.paymentRequest.create({
        data: { venueId: venue.id, name, phone, quantity, amount },
        select: { id: true, quantity: true, amount: true },
      });

      return res.status(201).json({
        success: true,
        data: {
          id: request.id,
          quantity: request.quantity,
          amount: request.amount.toString(),
          paymentUrl: venue.paymentLinks[quantity - 1],
        },
      });
    } catch (err) {
      if (err instanceof AppError) return failApp(res, err);
      console.error('[payment-requests.create]', err);
      return res.status(500).json({ success: false, error: 'Failed to create payment request' });
    }
  });

  /**
   * The buyer ticks "I paid" on the payment screen. This only records a claim for the admin
   * to check against the receipt; it does not mark anything as paid.
   */
  router.post('/:id/buyer-confirm', registerRateLimit, (req, res) =>
    stampFirstTime(prisma, 'buyerConfirmedAt', req.params.id, res),
  );

  /** The buyer opened the payment link. Records who reached the payment page. */
  router.post('/:id/link-open', registerRateLimit, (req, res) =>
    stampFirstTime(prisma, 'linkOpenedAt', req.params.id, res),
  );

  // Admin list: same ownership rules as tickets — Super Admin sees all, others only their events.
  router.get('/', requireAuth, requirePermission('tickets.view'), async (req, res) => {
    const venueId = typeof req.query.venueId === 'string' ? req.query.venueId : '';
    try {
      const actor = actorOf(req);
      if (venueId) await loadOwnedVenue(venueId, actor);
      const requests = await prisma.paymentRequest.findMany({
        where: venueId ? { venueId } : actor.isSuperAdmin ? {} : { venue: { createdById: actor.id } },
        orderBy: { createdAt: 'desc' },
        take: 1000,
        select: {
          id: true,
          venueId: true,
          name: true,
          phone: true,
          quantity: true,
          amount: true,
          createdAt: true,
          buyerConfirmedAt: true,
          linkOpenedAt: true,
        },
      });
      return res.json({
        success: true,
        data: requests.map(r => ({ ...r, amount: r.amount.toString() })),
      });
    } catch (err) {
      if (err instanceof AppError) return failApp(res, err);
      console.error('[payment-requests.list]', err);
      return res.status(500).json({ success: false, error: 'Failed to fetch payment requests' });
    }
  });

  return router;
}
