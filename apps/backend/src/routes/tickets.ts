import { eventCutoff } from '../services/afisha';
import { salesDashboard } from '../services/sales-dashboard';
import { dashboardRevision, waitForDashboard } from '../services/dashboard-updates';
import type { Furniture } from '../services/furniture';
import { buyerFields } from '../services/buyerFields';
import { Router, type RequestHandler } from 'express';
import {
  EmailJobStatus,
  Prisma,
  Ticket,
  TicketStatus as PrismaTicketStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { actorOf, requireAuth, requirePermission } from '../middleware/auth';
import { assertScopeCoversVenue, checkinScopeOf, requireCheckinAccess } from '../middleware/checkin-access';
import { registerRateLimit } from '../middleware/register-rate-limit';
import { AuditActions, recordAudit } from '../services/audit';
import { resolveUploadPath } from '../services/storage';
import { isSellableZone } from '../services/general-admission';
import { prisma } from '../db';
import { getBookingHoldMs, PaymentError, PaymentService } from '../services/payments/payment-service';
import { expireStaleBookings } from '../services/booking-expiry';
import { enqueueTicketConfirmedEmail, kickEmailJobProcessing } from '../services/email';
import type { EmailJobProcessor } from '../services/email';
import { z } from 'zod';
import { AppError, ErrorCodes, fail, failApp, failZod, isPrismaErrorCode, registerValidationCode } from '../errors';
import { recordClient } from '../services/payment-diagnostics';
import { logScope } from '../middleware/requestId';
import { TICKET_PLACE_INCLUDE, eventSummary, withPlace } from '../services/ticket-dto';
import { allocateFreeTableSeats, lockSeats } from '../services/tableSeats';
import { cartItemSchema, planCartUnits } from '../services/cart-plan';
import { assertDiscountApplies, lockUsablePromo } from '../services/promo';
import { quoteListPrices } from '../services/promo-pricing';
import { loadOwnedVenue, loadReadableVenue, venueReadWhere } from '../services/venue-access';
import { hasValidTicket, loadTicketPdfData, renderTicketPdf, ticketPdfFilename } from '../services/ticket-pdf';
import { resolvePublicFrontendUrl, resolveSupportEmail } from '../services/email/config';
import type { Actor } from '../services/permissions';

let emailJobProcessor: EmailJobProcessor | null = null;
let paymentService: PaymentService | null = null;

/** Optional post-response kick; set from createApp when available. */
export function setTicketsEmailProcessor(processor: EmailJobProcessor): void {
  emailJobProcessor = processor;
}

export function setTicketsPaymentService(service: PaymentService): void {
  paymentService = service;
}

function kickEmailJobs(): void {
  if (emailJobProcessor) {
    kickEmailJobProcessing(emailJobProcessor);
  }
}

export const ticketsRouter = Router();

const ACTIVE_TICKET_STATUSES: PrismaTicketStatus[] = ['BOOKED', 'PENDING', 'CONFIRMED'];

/**
 * A card payment for this checkout that took money but could not confirm the
 * booking (paid after the hold ended, amount mismatch). The buyer must see that
 * the money arrived, not a plain "booking expired" with no mention of it.
 */
async function getPaymentReview(checkoutId: string): Promise<{ amount: string; refunded: boolean } | null> {
  const payment = await prisma.payment.findFirst({
    where: { checkoutId, status: 'REQUIRES_REVIEW' },
    orderBy: { createdAt: 'desc' },
    select: { amount: true, refundedAmount: true },
  });
  if (!payment) return null;
  return {
    amount: payment.amount.toFixed(4),
    refunded: payment.refundedAmount.greaterThanOrEqualTo(payment.amount),
  };
}

async function getTicketEmailDelivery(checkoutId: string): Promise<{
  status: EmailJobStatus;
  recipient: string;
  acceptedAt: string | null;
  deliveredAt: string | null;
} | null> {
  const job = await prisma.emailJob.findUnique({
    where: {
      type_checkoutId: {
        type: 'TICKET_CONFIRMED',
        checkoutId,
      },
    },
    select: {
      status: true,
      recipient: true,
      acceptedAt: true,
      deliveredAt: true,
    },
  });
  if (!job) return null;
  return {
    status: job.status,
    recipient: job.recipient,
    acceptedAt: job.acceptedAt?.toISOString() ?? null,
    deliveredAt: job.deliveredAt?.toISOString() ?? null,
  };
}

function toEmailDeliveryDto(job: {
  status: EmailJobStatus;
  recipient: string;
  acceptedAt: Date | null;
  deliveredAt: Date | null;
}) {
  return {
    status: job.status,
    recipient: job.recipient,
    acceptedAt: job.acceptedAt?.toISOString() ?? null,
    deliveredAt: job.deliveredAt?.toISOString() ?? null,
  };
}

// Public ticket URLs are capability-links, but they still must not leak
// phone/email (AUDIT S5). Name/status/zone stay; contacts stay on requireAuth
// list endpoints only. TicketView already hides missing phone/email.
function withoutContactInfo<T extends { phone: string; email: string | null; buyerName?: string | null }>(
  ticket: T,
): Omit<T, 'phone' | 'email' | 'buyerName'> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructured only to omit them
  const { phone, email, buyerName, ...rest } = ticket;
  return rest;
}

async function assertTicketVenueAccess(ticket: { venueId: string }, actor: Actor): Promise<void> {
  await loadOwnedVenue(ticket.venueId, actor);
}

ticketsRouter.get('/stats/changes', requireAuth, requirePermission('stats.view'), async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  await waitForDashboard(String(req.query.revision), controller.signal);
  if (!res.destroyed) res.set('Cache-Control', 'no-store').json({ success: true, data: true });
});

ticketsRouter.get('/stats/dashboard', requireAuth, requirePermission('stats.view'), async (req, res, next) => {
  try {
    const revision = dashboardRevision();
    const data = await salesDashboard(venueReadWhere(actorOf(req)));
    res.set('Cache-Control', 'no-store').json({ success: true, data: { ...data, revision } });
  } catch (error) {
    next(error);
  }
});

// GET /api/tickets?status=PENDING&venueId=xxx  (admin only)
ticketsRouter.get('/', requireAuth, requirePermission('tickets.view'), async (req, res) => {
  const { status, venueId } = req.query;
  try {
    const actor = actorOf(req);
    if (typeof venueId === 'string' && venueId.length > 0) {
      await loadReadableVenue(venueId, actor);
    }
    const ownerWhere = venueReadWhere(actor);
    const tickets = await prisma.ticket.findMany({
      where: {
        ...(status ? { status: status as PrismaTicketStatus } : {}),
        ...(typeof venueId === 'string' && venueId.length > 0
          ? { venueId }
          : 'createdById' in ownerWhere
            ? { venue: ownerWhere }
            : {}),
      },
      include: TICKET_PLACE_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });

    const checkoutIds = [...new Set(tickets.map(t => t.groupId ?? t.id))];
    const jobs =
      checkoutIds.length === 0
        ? []
        : await prisma.emailJob.findMany({
            where: {
              type: 'TICKET_CONFIRMED',
              checkoutId: { in: checkoutIds },
            },
            select: {
              checkoutId: true,
              status: true,
              recipient: true,
              acceptedAt: true,
              deliveredAt: true,
            },
          });
    const jobByCheckout = new Map(jobs.map(j => [j.checkoutId, j]));
    const holdingMoney = await checkoutsHoldingCardMoney(prisma, checkoutIds);

    const data = tickets.map(ticket => {
      const checkoutId = ticket.groupId ?? ticket.id;
      const job = jobByCheckout.get(checkoutId);
      return {
        ...withPlace(ticket),
        emailDelivery: job ? toEmailDeliveryDto(job) : null,
        // Same rule as DELETE: the admin UI explains instead of offering a delete
        // the server would refuse.
        cardMoneyHeld: ticket.status !== 'REFUNDED' && holdingMoney.has(checkoutId),
      };
    });

    return res.json({ success: true, data });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return res.status(500).json({ success: false, error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Failed to fetch tickets' } });
  }
});

// GET /api/tickets/group/:groupId
// A bare groupId establishes no single "owner" the way a specific ticket id
// does — it's someone asking about the whole group, not "my own ticket" — so
// strip contact info from everyone here, including the representative ticket.
ticketsRouter.get('/group/:groupId', async (req, res) => {
  try {
    const members = await prisma.ticket.findMany({
      where: { groupId: req.params.groupId },
      include: TICKET_PLACE_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });
    if (!members.length) {
      return fail(res, 404, ErrorCodes.TICKET_NOT_FOUND, 'Group not found');
    }
    const mainTicket = members[0];
    const venue = await prisma.venue.findUnique({
      where: { id: mainTicket.venueId },
      select: { currency: true, name: true, slug: true, date: true },
    });
    const [emailDelivery, paymentReview] = await Promise.all([
      getTicketEmailDelivery(req.params.groupId),
      getPaymentReview(req.params.groupId),
    ]);
    return res.json({
      success: true,
      data: {
        ticket: withoutContactInfo(withPlace(mainTicket)),
        members: members.map(m => withoutContactInfo(withPlace(m))),
        currency: venue?.currency ?? '₼',
        event: eventSummary(venue),
        emailDelivery,
        paymentReview,
      },
    });
  } catch {
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to fetch group');
  }
});

// GET /api/tickets/:id
// id may be an individual ticket's own id, or — for a group purchase — the
// group's shared QR value, which is a standalone groupId rather than any
// member's own id (see /register). Try a direct lookup first, then fall back
// to treating id as a groupId, so scanning the group QR keeps working no
// matter which member ticket gets deleted later.
ticketsRouter.get('/:id', async (req, res) => {
  try {
    let ticket = await prisma.ticket.findUnique({
      where: { id: req.params.id },
      include: TICKET_PLACE_INCLUDE,
    });
    let members: (Ticket & { seat: { number: number; posInSection: number; tableId: string | null } | null; table: { number: number } | null })[] | null = null;
    if (!ticket) {
      const groupMembers = await prisma.ticket.findMany({
        where: { groupId: req.params.id },
        include: TICKET_PLACE_INCLUDE,
        orderBy: { createdAt: 'asc' },
      });
      if (groupMembers.length === 0) {
        return fail(res, 404, ErrorCodes.TICKET_NOT_FOUND, 'Ticket not found');
      }
      ticket = groupMembers[0];
      members = groupMembers;
    } else if (ticket.groupId) {
      members = await prisma.ticket.findMany({
        where: { groupId: ticket.groupId },
        include: TICKET_PLACE_INCLUDE,
        orderBy: { createdAt: 'asc' },
      });
    }
    const venue = await prisma.venue.findUnique({
      where: { id: ticket.venueId },
      select: { currency: true, name: true, slug: true, date: true },
    });
    const checkoutId = ticket.groupId ?? ticket.id;
    const [emailDelivery, paymentReview] = await Promise.all([
      getTicketEmailDelivery(checkoutId),
      getPaymentReview(checkoutId),
    ]);
    return res.json({
      success: true,
      data: {
        ticket: withoutContactInfo(withPlace(ticket)),
        members: members?.map(m => withoutContactInfo(withPlace(m))) ?? null,
        currency: venue?.currency ?? '₼',
        event: eventSummary(venue),
        emailDelivery,
        paymentReview,
      },
    });
  } catch {
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to fetch ticket');
  }
});

// GET /api/tickets/:id/pdf
// Same capability-link access as GET /:id: id is a member ticket's id or the group's QR
// value. Handed out only while the checkout still has a confirmed guest, like the QR on
// the ticket page.
ticketsRouter.get('/:id/pdf', async (req, res) => {
  try {
    const direct = await prisma.ticket.findUnique({
      where: { id: req.params.id },
      select: { id: true, groupId: true },
    });
    const checkoutId = direct ? direct.groupId ?? direct.id : req.params.id;
    const data = await loadTicketPdfData(prisma, checkoutId, {
      publicFrontendUrl: resolvePublicFrontendUrl(),
      supportEmail: resolveSupportEmail(),
    });
    if (!data) {
      return fail(res, 404, ErrorCodes.TICKET_NOT_FOUND, 'Ticket not found');
    }
    if (!hasValidTicket(data)) {
      return fail(res, 409, ErrorCodes.TICKET_NOT_CONFIRMED, 'Ticket is not confirmed');
    }
    const pdf = await renderTicketPdf(data);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${ticketPdfFilename(data)}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(pdf);
  } catch (err) {
    console.error('[tickets/pdf] error:', err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to build ticket PDF');
  }
});

// POST /api/tickets/register
// A single checkout can span multiple zones — each cart item is either a set
// of specific seats (SEATED or TABLE chairs), a quantity of chairs at one
// table (legacy TABLE), or a plain quantity (GENERAL). One ticket row is
// created per person/seat, all sharing one groupId. Table chairs are real
// Seat rows: the purchasable unit is the chair, not the table.
const registerSchema = z.object({
  ...buyerFields,
  venueId: z.string().min(1),
  items: z.array(cartItemSchema).min(1).max(20),
  guestNames: z.array(z.string().max(200)).max(50).optional().default([]),
  deposits: z.record(z.string()).optional(),
  promoCode: z.string().trim().min(1).max(32).optional(),
});

const registerTickets: RequestHandler = async (req, res) => {
  const giftId: string | undefined = res.locals.giftId;
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return failZod(res, parsed.error, registerValidationCode(parsed.error));
  }
  const { name, phone, email, venueId, items, guestNames, promoCode } = parsed.data;
  const activeStatuses: PrismaTicketStatus[] = ['BOOKED', 'PENDING', 'CONFIRMED'];
  const now = new Date();

  try {
    await expireStaleBookings(prisma);

    const result = await prisma.$transaction(async tx => {
      // Mirrors the by-slug lookup's 404 for hidden venues (venues.ts) — a
      // venueId is visible to anyone who viewed the event page before it was
      // hidden or the date passed, so this must be re-checked here too, not
      // just when the page first loads.
      // Grid saves take the exclusive lock before inspecting active tickets.
      await tx.$queryRaw`SELECT id FROM "Venue" WHERE id = ${venueId} FOR SHARE`;
      const venue = await tx.venue.findUnique({ where: { id: venueId } });
      if (!venue) {
        throw new AppError(ErrorCodes.EVENT_NOT_FOUND, 'Event not found', 404);
      }
      // salesDisabled: a listing-only event, the venue sells tickets itself.
      // soon: announced without a date, its seat map is not public yet.
      if (!venue.active || venue.salesDisabled || venue.soon || (venue.date !== null && venue.date <= eventCutoff())) {
        throw new AppError(ErrorCodes.EVENT_NOT_AVAILABLE, 'Event is not available for purchase', 409);
      }

      const zoneIds = [...new Set(items.map(i => i.zoneId))];
      const zones = await tx.zone.findMany({ where: { id: { in: zoneIds }, venueId } });
      const zoneById = new Map(zones.map(z => [z.id, z]));
      // A zone of the other mode (seat map vs general admission) is not on sale.
      if (zoneById.size !== zoneIds.length || zones.some(z => !isSellableZone(venue, z.id))) {
        throw new AppError(ErrorCodes.ZONE_NOT_FOUND, 'One or more zones not found', 404);
      }

      for (const zone of zones) {
        if (zone.depositMode === 'NONE') continue;
        const terms = JSON.stringify([zone.depositMode, zone.depositAmount, zone.depositNote]);
        if (parsed.data.deposits?.[zone.id] !== terms) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Обновите страницу и подтвердите условия депозита', 409);
        }
      }
      interface Slot { rowNumber?: number | null; zoneId: string; zone: (typeof zones)[number]; seatId?: string; tableId?: string }
      const slots: Slot[] = planCartUnits(items, zoneById).map(unit => ({
        zoneId: unit.zoneId,
        zone: zoneById.get(unit.zoneId)!,
        seatId: unit.seatId,
        tableId: unit.tableId,
      }));

      const claimedSeatIds = new Set<string>();

      if (giftId) {
        const redeemed = await tx.giftOrder.updateMany({
          where: { id: giftId, issuedAt: { not: null }, redeemedAt: null, blocked: false,
            until: { gt: new Date() }, quantity: slots.length },
          data: { redeemedAt: now, concert: [venue.name, venue.date?.toLocaleDateString('ru-RU', { timeZone: 'Asia/Baku' })].filter(Boolean).join(' · ') },
        });
        if (!redeemed.count) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Проверьте статус сертификата и количество мест', 409);
      }

      const explicitSeatIds = slots.map(s => s.seatId).filter((x): x is string => !!x);
      if (new Set(explicitSeatIds).size !== explicitSeatIds.length) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Duplicate seats selected', 400);
      }

      const chairPositions = new Map<string, number>();
      if (explicitSeatIds.length > 0) {
        const seats = await tx.seat.findMany({ where: { id: { in: explicitSeatIds } } });
        if (seats.length !== explicitSeatIds.length) {
          throw new AppError(ErrorCodes.SEAT_NOT_FOUND, 'One or more seats not found', 404);
        }
        const seatById = new Map(seats.map(s => [s.id, s]));
        for (const slot of slots) {
          if (!slot.seatId) continue;
          const seat = seatById.get(slot.seatId)!;
          slot.rowNumber = seat.rowNumber;
          if (seat.zoneId !== slot.zoneId) {
            throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Seat does not belong to the selected zone', 400);
          }
          if (slot.zone.type === 'TABLE') {
            if (!seat.tableId) {
              throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Seat is not a table chair', 400);
            }
            chairPositions.set(seat.id, seat.posInSection);
            slot.tableId = seat.tableId;
          } else if (seat.tableId) {
            throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Table chairs cannot be booked in a seated zone', 400);
          }
        }
      }

      // Lock tables before seats (sorted) so a seatIds checkout and a
      // tableId+quantity checkout cannot deadlock on the same table.
      const tableIds = [...new Set(slots.map(s => s.tableId).filter((x): x is string => !!x))].sort();
      if (tableIds.length > 0) {
        const tables = await tx.zoneTable.findMany({ where: { id: { in: tableIds } } });
        if (tables.length !== tableIds.length) {
          throw new AppError(ErrorCodes.TABLE_NOT_FOUND, 'One or more tables not found', 404);
        }
        for (const table of tables) {
          const selected = slots.filter(s => s.tableId === table.id);
          const config = (venue.gridLayout as { furniture?: Furniture[] } | null)?.furniture
            ?.find(t => t.row === table.row && t.col === table.col);
          if (config?.groups) {
            const groups = config.groups;
            const positions = new Set(selected.map(s => s.seatId ? chairPositions.get(s.seatId) : undefined));
            const chosen = new Set([...positions].map(i => i == null ? undefined : groups[i]));
            if (chosen.has(undefined) || groups.length !== table.chairCount ||
                groups.some((g, i) => chosen.has(g) && !positions.has(i))) {
              throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Выберите все места группы на схеме', 409);
            }
          }
          if (selected.some(s => s.zoneId !== table.zoneId) ||
              (selected[0].zone.depositMode === 'WHOLE' && selected.length !== table.chairCount)) {
            throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Выберите все места за столом в одной зоне', 409);
          }
        }
        for (const tableId of tableIds) {
          await tx.$queryRaw`SELECT id FROM "ZoneTable" WHERE id = ${tableId} FOR UPDATE`;
        }
      }

      const quantityTableIds = [...new Set(
        slots.filter(s => s.tableId && !s.seatId).map(s => s.tableId!),
      )];
      const quantityChairs = quantityTableIds.length > 0
        ? await tx.seat.findMany({ where: { tableId: { in: quantityTableIds } }, select: { id: true } })
        : [];
      const seatsToLock = [...new Set([...explicitSeatIds, ...quantityChairs.map(c => c.id)])].sort();
      await lockSeats(tx, seatsToLock);

      for (const seatId of explicitSeatIds) claimedSeatIds.add(seatId);

      for (const tableId of quantityTableIds) {
        const unassigned = slots.filter(s => s.tableId === tableId && !s.seatId);
        const allocated = await allocateFreeTableSeats(tx, tableId, unassigned.length, claimedSeatIds);
        for (let i = 0; i < unassigned.length; i++) {
          unassigned[i].seatId = allocated[i];
          claimedSeatIds.add(allocated[i]);
        }
      }

      const allSeatIds = slots.map(s => s.seatId).filter((x): x is string => !!x);
      if (allSeatIds.length > 0) {
        const taken = await tx.ticket.findFirst({
          where: { seatId: { in: allSeatIds }, status: { in: activeStatuses } },
        });
        if (taken) {
          throw new AppError(ErrorCodes.SEAT_ALREADY_BOOKED, 'Seat is already booked', 409);
        }
      }

      // GENERAL zones: enough declared capacity left
      const generalZoneIds = [...new Set(
        slots.filter(s => !s.seatId && !s.tableId).map(s => s.zoneId),
      )];
      for (const zoneId of generalZoneIds) {
        const zone = zoneById.get(zoneId)!;
        // Same race as tables above, for GENERAL zones sold by declared
        // capacity rather than a real Seat row — lock the zone row first.
        await tx.$queryRaw`SELECT id FROM "Zone" WHERE id = ${zoneId} FOR UPDATE`;
        const requested = slots.filter(s => s.zoneId === zoneId && !s.seatId && !s.tableId).length;
        const occupied = await tx.ticket.count({ where: { zoneId, status: { in: activeStatuses } } });
        if (occupied + requested > zone.capacity) {
          throw new AppError(ErrorCodes.ZONE_CAPACITY_EXCEEDED, `Not enough seats available in zone "${zone.name}"`, 409);
        }
      }

      const holdMs = getBookingHoldMs();
      const expiresAt = new Date(now.getTime() + holdMs);

      const names = [
        name,
        ...Array.from({ length: slots.length - 1 }, (_, i) => guestNames[i]?.trim() || `Гость ${i + 1}`),
      ];
      const listPrices = slots.map(slot => slot.zone.price);
      const promo = promoCode ? await lockUsablePromo(tx, venueId, promoCode, now) : null;
      const quoted = promo ? quoteListPrices(listPrices, promo.type, promo.value) : null;
      if (quoted) assertDiscountApplies(quoted.discount);
      const ticketRows = slots.map((slot, i) => {
        const priced = giftId ? { price: 0, listPrice: slot.zone.price, discountAmount: slot.zone.price } : quoted?.priced[i] ?? {
          price: slot.zone.price,
          listPrice: slot.zone.price,
          discountAmount: 0,
        };
        return {
          buyerName: name,
          name: names[i],
          phone,
          email,
          venueId,
          zoneId: slot.zoneId,
          zoneName: slot.rowNumber ? `${slot.zone.name} · Ряд ${slot.rowNumber}` : slot.zone.name,
          depositAcceptedAt: slot.zone.depositMode === 'NONE' ? null : now,
          depositInfo: slot.zone.depositMode === 'NONE' ? null :
            ['Депозит в заведении', slot.zone.depositAmount, venue.currency,
              slot.zone.depositMode === 'PERSON' ? 'на человека' : 'за весь стол', slot.zone.depositNote].join(' ').trim(),
          price: priced.price,
          listPrice: priced.listPrice,
          discountAmount: priced.discountAmount,
          promoCodeId: promo?.id ?? null,
          promoCode: promo?.code ?? null,
          status: 'BOOKED' as const,
          bookedAt: now,
          expiresAt,
          seatId: slot.seatId,
          tableId: slot.tableId,
        };
      });

      // The shared QR code has its own identifier.
      const groupId = ticketRows.length > 1 ? randomUUID() : null;
      const mainTicket = await tx.ticket.create({ data: { ...ticketRows[0], groupId } });
      if (groupId) {
        await tx.ticket.createMany({
          data: ticketRows.slice(1).map(t => ({ ...t, groupId })),
        });
      }

      const totalPrice = ticketRows.reduce((sum, t) => sum + t.price, 0);
      const discount = ticketRows.reduce((sum, t) => sum + t.discountAmount, 0);

      // Nothing to pay (100% promo code): there is no bank step, so the booking is
      // confirmed right here. The gateway would accept a 0.00 order but never
      // complete it, leaving the buyer with a booking that can only expire.
      const free = ticketRows.every(t => t.price <= 0);
      if (free) {
        const checkoutId = groupId ?? mainTicket.id;
        await tx.ticket.updateMany({
          where: { OR: [{ id: mainTicket.id }, ...(groupId ? [{ groupId }] : [])] },
          data: { status: 'CONFIRMED', confirmationSource: 'FREE', confirmedAt: now, expiresAt: null },
        });
        await enqueueTicketConfirmedEmail(tx, checkoutId, ticketRows);
      }

      return {
        id: mainTicket.id,
        groupId,
        totalPrice,
        discount,
        promoCode: promo?.code ?? null,
        status: free ? ('CONFIRMED' as const) : ('BOOKED' as const),
        expiresAt: free ? null : expiresAt.toISOString(),
      };
    });

      void recordClient(req, 'Оформлена бронь', { checkoutId: result.groupId ?? result.id });
      logScope('tickets/register', 'checkout created', {
        ticketId: result.id,
        groupId: result.groupId,
        totalPrice: result.totalPrice,
        status: result.status,
      });
      if (result.status === 'CONFIRMED') kickEmailJobs();
      return res.status(201).json({ success: true, data: result });
  } catch (err) {
    if (err instanceof AppError) {
      return failApp(res, err);
    }
    // SEATED zones have no row-lock (unlike tables/GENERAL zones above) —
    // the partial unique index on live seatId is the actual guard against a
    // double-booking race. Concurrent checkout for the same seat surfaces
    // here as P2002 rather than failing the earlier findFirst pre-check.
    // Check .code (and nested cause) rather than instanceof: Prisma may wrap
    // the error across the transaction boundary or a duplicate client copy.
    if (isPrismaErrorCode(err, 'P2002')) {
      return fail(res, 409, ErrorCodes.SEAT_ALREADY_BOOKED, 'Seat is already booked');
    }
    console.error('[register] error:', err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to register');
  }
};
ticketsRouter.post('/register', registerRateLimit, registerTickets);
ticketsRouter.post('/gift/:giftId/register', requireAuth, (req, res, next) => {
  if (!actorOf(req).isSuperAdmin) return fail(res, 403, ErrorCodes.FORBIDDEN, 'Нет доступа');
  if (req.body?.promoCode) return fail(res, 400, ErrorCodes.VALIDATION_ERROR, 'Промокод недоступен');
  res.locals.giftId = req.params.giftId;
  next();
}, registerTickets);

// POST /api/tickets/:id/confirm-manually  (admin: gift / giveaway)
const confirmManuallySchema = z.object({
  reason: z.string().min(3).max(500),
  confirmGroup: z.boolean().optional().default(true),
});

ticketsRouter.post('/:id/confirm-manually', requireAuth, requirePermission('tickets.edit'), async (req, res) => {
  const parsed = confirmManuallySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
  }
  const { reason, confirmGroup } = parsed.data;
  const activeStatuses: PrismaTicketStatus[] = ['BOOKED', 'PENDING', 'CONFIRMED'];

  try {
    const result = await prisma.$transaction(async tx => {
      const ticket = await tx.ticket.findUnique({ where: { id: req.params.id } });
      if (!ticket) {
        throw new AppError(ErrorCodes.TICKET_NOT_FOUND, 'Ticket not found', 404);
      }
      await assertTicketVenueAccess(ticket, actorOf(req));
      if (ticket.status === 'CONFIRMED' && ticket.confirmationSource === 'MANUAL') {
        return { ticket, alreadyConfirmed: true };
      }
      if (ticket.status !== 'BOOKED') {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Only booked tickets can be confirmed manually', 409);
      }

      const filter = confirmGroup && ticket.groupId
        ? { groupId: ticket.groupId }
        : { id: ticket.id };

      const targets = await tx.ticket.findMany({ where: filter });
      if (targets.some(t => t.status !== 'BOOKED')) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Not all tickets in the group are booked', 409);
      }

      for (const target of targets) {
        if (target.seatId) {
          const conflict = await tx.ticket.findFirst({
            where: {
              seatId: target.seatId,
              status: { in: activeStatuses },
              id: { not: target.id },
            },
          });
          if (conflict) {
            throw new AppError(ErrorCodes.SEAT_ALREADY_BOOKED, 'Seat is no longer available', 409);
          }
        }
      }

      const now = new Date();
      await tx.ticket.updateMany({
        where: { id: { in: targets.map(t => t.id) } },
        data: {
          status: 'CONFIRMED',
          confirmationSource: 'MANUAL',
          confirmedAt: now,
          confirmationNote: reason,
        },
      });

      const emailCheckoutId =
        confirmGroup && ticket.groupId ? ticket.groupId : ticket.id;
      await enqueueTicketConfirmedEmail(tx, emailCheckoutId, targets);

      const updated = await tx.ticket.findUnique({ where: { id: req.params.id } });
      return { ticket: updated, alreadyConfirmed: false, checkoutId: emailCheckoutId };
    });

    if (!result.alreadyConfirmed) {
      kickEmailJobs();
    }

    return res.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof AppError) {
      return failApp(res, err);
    }
    console.error('[confirm-manually] error:', err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to confirm manually');
  }
});

// GET /api/tickets/:id/receipt  (admin only)
// receiptLink used to be served directly by express.static at a guessable
// /uploads/receipts/... path with no auth at all — a bank receipt is
// sensitive, so it's gated behind requireAuth here instead (see index.ts,
// which now blocks /uploads/receipts/* from the static mount).
ticketsRouter.get('/:id/receipt', requireAuth, requirePermission('tickets.view'), async (req, res) => {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: req.params.id } });
    if (!ticket) {
      return res.status(404).json({ success: false, error: 'Receipt not found' });
    }
    await loadReadableVenue(ticket.venueId, actorOf(req));
    if (!ticket.receiptLink) {
      return res.status(404).json({ success: false, error: 'Receipt not found' });
    }
    return res.sendFile(resolveUploadPath(ticket.receiptLink), err => {
      if (err && !res.headersSent) {
        res.status(404).json({ success: false, error: 'Receipt file not found' });
      }
    });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return res.status(500).json({ success: false, error: 'Failed to fetch receipt' });
  }
});

/*
 * CHECKIN_ACCESS_NOTE: door staff are not event owners. An admin with `tickets.checkin`
 * admits guests to any event, and a door-staff link (CheckinPass) to its own event only —
 * see middleware/checkin-access.ts. Every other change to a ticket still needs owner access.
 */

// POST /api/tickets/:id/checkin
ticketsRouter.post('/:id/checkin', requireCheckinAccess, async (req, res) => {
  try {
    const ticket = await prisma.ticket.findUnique({ where: { id: req.params.id } });
    if (!ticket) {
      return fail(res, 404, ErrorCodes.TICKET_NOT_FOUND, 'Ticket not found');
    }
    assertScopeCoversVenue(checkinScopeOf(req), ticket.venueId);
    if (ticket.status !== 'CONFIRMED') {
      return fail(res, 409, ErrorCodes.TICKET_NOT_CONFIRMED, 'Ticket is not confirmed');
    }
    if (ticket.checkedIn) {
      return fail(res, 409, ErrorCodes.TICKET_ALREADY_CHECKED_IN, 'Ticket already checked in');
    }
    const updated = await prisma.ticket.update({
      where: { id: req.params.id },
      data: { checkedIn: true, checkedInAt: new Date() },
      include: TICKET_PLACE_INCLUDE,
    });
    logScope('tickets/checkin', 'ticket checked in', { ticketId: ticket.id, groupId: ticket.groupId });
    return res.json({ success: true, data: withPlace(updated) });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to check in');
  }
});

// POST /api/tickets/group/:groupId/checkin
const checkinGroupSchema = z.object({
  personIds: z.array(z.string()).min(1),
});

ticketsRouter.post('/group/:groupId/checkin', requireCheckinAccess, async (req, res) => {
  const parsed = checkinGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
  }
  try {
    const members = await prisma.ticket.findMany({
      where: { groupId: req.params.groupId },
    });
    if (!members.length) {
      return fail(res, 404, ErrorCodes.TICKET_NOT_FOUND, 'Group not found');
    }
    assertScopeCoversVenue(checkinScopeOf(req), members[0].venueId);
    const targets = members.filter(m => parsed.data.personIds.includes(m.id));
    if (targets.length === 0) {
      return fail(res, 400, ErrorCodes.VALIDATION_ERROR, 'No matching tickets in group');
    }
    if (targets.some(t => t.status !== 'CONFIRMED')) {
      return fail(res, 409, ErrorCodes.TICKET_NOT_CONFIRMED, 'Ticket is not confirmed');
    }
    if (targets.every(t => t.checkedIn)) {
      return fail(res, 409, ErrorCodes.TICKET_ALREADY_CHECKED_IN, 'Ticket already checked in');
    }
    await prisma.ticket.updateMany({
      where: {
        id: { in: targets.filter(t => !t.checkedIn).map(t => t.id) },
        groupId: req.params.groupId,
        status: 'CONFIRMED',
        checkedIn: false,
      },
      data: { checkedIn: true, checkedInAt: new Date() },
    });
    const updatedMembers = await prisma.ticket.findMany({
      where: { groupId: req.params.groupId },
      include: TICKET_PLACE_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });
    logScope('tickets/checkin-group', 'group checked in', {
      groupId: req.params.groupId,
      count: targets.filter(t => !t.checkedIn).length,
    });
    return res.json({ success: true, data: { groupId: req.params.groupId, members: updatedMembers.map(withPlace) } });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return res.status(500).json({ success: false, error: 'Failed to check in group' });
  }
});

/**
 * Checkouts with card money that is not fully returned, or a payment still open on
 * the bank page. Deleting a ticket of such a checkout would leave the bank charge
 * with no ticket and no refund trail — the ticket must be refunded first.
 */
async function checkoutsHoldingCardMoney(
  db: Prisma.TransactionClient,
  checkoutIds: string[],
): Promise<Set<string>> {
  if (checkoutIds.length === 0) return new Set();
  const payments = await db.payment.findMany({
    where: {
      checkoutId: { in: checkoutIds },
      status: { in: ['CREATED', 'PROCESSING', 'SUCCEEDED', 'REQUIRES_REVIEW'] },
    },
    select: { checkoutId: true, status: true, amount: true, refundedAmount: true },
  });
  return new Set(
    payments
      .filter(p => p.status === 'CREATED' || p.status === 'PROCESSING' || p.refundedAmount.lessThan(p.amount))
      .map(p => p.checkoutId),
  );
}

// POST /api/tickets/:id/refund
// :id is any ticket of the checkout. ticketIds lists who to refund — one person
// from a group is a partial refund of that card payment.
const refundSchema = z.object({
  ticketIds: z.array(z.string().min(1)).min(1).max(50),
  // Guests who already came in are refunded only on an explicit second confirmation.
  allowCheckedIn: z.boolean().optional(),
});

ticketsRouter.post('/:id/refund', requireAuth, requirePermission('tickets.refund'), async (req, res) => {
  const parsed = refundSchema.safeParse(req.body);
  if (!parsed.success) {
    return failZod(res, parsed.error);
  }

  try {
    const anchor = await prisma.ticket.findUnique({ where: { id: req.params.id } });
    if (!anchor) {
      return fail(res, 404, ErrorCodes.TICKET_NOT_FOUND, 'Билет не найден');
    }
    await assertTicketVenueAccess(anchor, actorOf(req));

    const checkoutId = anchor.groupId ?? anchor.id;
    const uniqueIds = [...new Set(parsed.data.ticketIds)];
    const targets = await prisma.ticket.findMany({ where: { id: { in: uniqueIds } } });
    if (targets.length !== uniqueIds.length) {
      return fail(res, 404, ErrorCodes.TICKET_NOT_FOUND, 'Билет не найден');
    }
    for (const ticket of targets) {
      if ((ticket.groupId ?? ticket.id) !== checkoutId) {
        return fail(res, 400, ErrorCodes.VALIDATION_ERROR, 'Билеты должны быть из одного заказа');
      }
      await assertTicketVenueAccess(ticket, actorOf(req));
    }

    if (!paymentService) {
      return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Платежи не настроены');
    }

    const allowCheckedIn = parsed.data.allowCheckedIn === true;
    const result = await paymentService.refundTickets(uniqueIds, actorOf(req).id, { allowCheckedIn });
    await recordAudit({
      action: AuditActions.TICKET_REFUND,
      actor: actorOf(req),
      req,
      resource: 'ticket',
      resourceId: anchor.id,
      metadata: {
        ticketIds: result.ticketIds,
        amount: result.amount,
        partial: result.partial,
        venueId: anchor.venueId,
        checkedInTicketIds: targets.filter(t => t.checkedIn).map(t => t.id),
      },
    });
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof PaymentError) {
      return fail(res, err.status, err.code, err.message);
    }
    if (err instanceof AppError) return failApp(res, err);
    console.error('[refund] error:', err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Не удалось оформить возврат');
  }
});

// PATCH /api/tickets/:id/status  (admin: confirm or reject)
const statusSchema = z.object({
  status: z.enum(['CONFIRMED', 'REJECTED']),
});

/**
 * Why a whole checkout may not be rejected right now, or null.
 * Card money must go back through a refund so the bank charge keeps its trail, and a guest
 * who is already inside cannot be "unadmitted" by a status change.
 */
async function rejectionBlocker(
  db: Prisma.TransactionClient,
  checkoutId: string,
  group: { checkedIn: boolean }[],
): Promise<AppError | null> {
  if (group.some(t => t.checkedIn)) {
    return new AppError(ErrorCodes.TICKET_ALREADY_CHECKED_IN, 'Гость по этому билету уже прошёл — изменить статус нельзя', 409);
  }
  if ((await checkoutsHoldingCardMoney(db, [checkoutId])).size > 0) {
    return new AppError(ErrorCodes.TICKET_PAID, 'Билет оплачен картой — сначала верните деньги', 409);
  }
  return null;
}

ticketsRouter.patch('/:id/status', requireAuth, requirePermission('tickets.edit'), async (req, res) => {
  const parsed = statusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
  }
  const auditStatusChange = () =>
    recordAudit({
      action: AuditActions.TICKET_STATUS,
      actor: actorOf(req),
      req,
      resource: 'ticket',
      resourceId: req.params.id,
      metadata: { status: parsed.data.status },
    });

  try {
    if (parsed.data.status === 'REJECTED') {
      const updated = await prisma.$transaction(async tx => {
        const ticket = await tx.ticket.findUnique({ where: { id: req.params.id } });
        if (!ticket) {
          throw new AppError(ErrorCodes.TICKET_NOT_FOUND, 'Ticket not found', 404);
        }
        await assertTicketVenueAccess(ticket, actorOf(req));

        const checkoutId = ticket.groupId ?? ticket.id;
        // Lock the checkout's payments so a late bank confirmation or a refund cannot
        // interleave with the money check below.
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE "checkoutId" = ${checkoutId} FOR UPDATE`;
        const updateFilter = ticket.groupId ? { groupId: ticket.groupId } : { id: ticket.id };
        const group = await tx.ticket.findMany({ where: updateFilter, select: { checkedIn: true } });
        const blocked = await rejectionBlocker(tx, checkoutId, group);
        if (blocked) throw blocked;

        await tx.ticket.updateMany({ where: updateFilter, data: { status: 'REJECTED' } });
        return tx.ticket.findUnique({ where: { id: req.params.id } });
      });
      await auditStatusChange();
      return res.json({ success: true, data: updated });
    }

    const result = await prisma.$transaction(async tx => {
      const ticket = await tx.ticket.findUnique({ where: { id: req.params.id } });
      if (!ticket) {
        throw new AppError(ErrorCodes.TICKET_NOT_FOUND, 'Ticket not found', 404);
      }
      await assertTicketVenueAccess(ticket, actorOf(req));

      const checkoutId = ticket.groupId ?? ticket.id;
      const group = await tx.ticket.findMany({
        where: {
          OR: [{ id: checkoutId }, { groupId: checkoutId }],
        },
      });

      const toConfirm = group.filter(t => t.status !== 'CONFIRMED');
      if (toConfirm.length === 0) {
        const updated = await tx.ticket.findUnique({ where: { id: req.params.id } });
        return { ticket: updated, newlyConfirmed: false, checkoutId };
      }

      // An EXPIRED/REJECTED ticket keeps its seatId, and the seat may have
      // been resold meanwhile. Reviving it would violate the partial unique
      // index on live seatId and surface as a 500, so refuse explicitly.
      const seatIds = [...new Set(toConfirm.map(t => t.seatId).filter((s): s is string => !!s))];
      if (seatIds.length > 0) {
        const conflict = await tx.ticket.findFirst({
          where: {
            seatId: { in: seatIds },
            status: { in: ACTIVE_TICKET_STATUSES },
            id: { notIn: toConfirm.map(t => t.id) },
          },
        });
        if (conflict) {
          throw new AppError(ErrorCodes.SEAT_ALREADY_BOOKED, 'Seat is no longer available', 409);
        }
      }

      const now = new Date();
      await tx.ticket.updateMany({
        where: { id: { in: toConfirm.map(t => t.id) } },
        data: {
          status: 'CONFIRMED',
          confirmationSource: 'MANUAL',
          confirmedAt: now,
        },
      });

      await enqueueTicketConfirmedEmail(tx, checkoutId, group);

      const updated = await tx.ticket.findUnique({ where: { id: req.params.id } });
      return { ticket: updated, newlyConfirmed: true, checkoutId };
    });

    if (result.newlyConfirmed) {
      kickEmailJobs();
    }

    await auditStatusChange();
    return res.json({ success: true, data: result.ticket });
  } catch (err) {
    if (err instanceof AppError) {
      return failApp(res, err);
    }
    // Last-resort guard for the seat race: the pre-check above and a
    // concurrent checkout can interleave, and the partial unique index wins.
    if (isPrismaErrorCode(err, 'P2002')) {
      return fail(res, 409, ErrorCodes.SEAT_ALREADY_BOOKED, 'Seat is no longer available');
    }
    console.error('[status] error:', err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to update status');
  }
});
