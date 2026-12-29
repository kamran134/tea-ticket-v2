import { eventCutoff } from '../afisha';
import {
  PaymentStatus,
  Prisma,
  PrismaClient,
  TicketStatus,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import type { IncomingHttpHeaders } from 'http';
import { amountsEqual, formatAmount, sumAmounts } from './decimal';
import type { PaymentProvider } from './payment-provider';
import type { ProviderPaymentState, ProviderPaymentStatus, WebhookEvent } from './types';

import { ACTIVE_PAYMENT_STATUSES, RefundDeclinedError, TERMINAL_PAYMENT_STATUSES } from './types';
import { expireStaleBookings as expireBookings, expireStalePayments as expirePayments } from '../booking-expiry';
import { enqueueTicketConfirmedEmail } from '../email';
import { enqueueMetaPurchase } from '../meta';
import { ErrorCodes } from '../../errors';
import { errorSummary } from '../payment-diagnostics';
import { logScope } from '../../middleware/requestId';

export { getBookingHoldMs } from '../ttl';

const ACTIVE_TICKET_STATUSES: TicketStatus[] = ['BOOKED', 'PENDING', 'CONFIRMED'];

// Terminal provider-side statuses that end the "keep polling" loop in reconcile/sync.
// Distinct from TERMINAL_PAYMENT_STATUSES (DB enum, includes REQUIRES_REVIEW which
// has no provider-side equivalent).
const PROVIDER_TERMINAL_STATUSES: readonly ProviderPaymentStatus[] = [
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
];

const SYNC_THROTTLE_MS = 2000;

/**
 * How long after creation an EXPIRED payment that has a bank order is still polled.
 * Our hold can end while the bank's hosted page is still open (it lives 10 minutes
 * on Kapital), so a customer can pay after we gave up on the session. Without this
 * window such a payment is never seen: money taken, no ticket, nothing to review.
 */
export const LATE_PAYMENT_WINDOW_MS = 30 * 60_000;

/** A pending refund younger than this may still have its bank call in flight. */
const REFUND_SETTLE_DELAY_MS = 60_000;

/**
 * A pending refund the bank still shows as not executed after this long is
 * declared failed. Shorter would risk releasing a postponed (pmo 4) refund that
 * the bank executes later — and an operator retrying it into a double refund.
 */
const REFUND_FAIL_AFTER_MS = 15 * 60_000;

/** Slack on top of the bank page lifetime: clock drift and the bank's own latency. */
export const PAYMENT_SESSION_MARGIN_MS = 60_000;

export interface PaymentServiceDeps {
  prisma: PrismaClient;
  provider: PaymentProvider;
  publicAppUrl: string;
  webhookBaseUrl: string;
  /** Nominal booking hold (BOOKING_TTL_SECONDS); caps how far a payment may extend it. */
  bookingHoldMs: number;
}

export interface CreatePaymentResponse {
  paymentId: string;
  redirectUrl: string;
  status: PaymentStatus;
  amount: string;
  expiresAt: string | null;
  returnToken: string;
}

export interface CreatePaymentOutcome {
  payment: CreatePaymentResponse;
  /** true when an active payment session of the checkout was returned instead of a new one. */
  reused: boolean;
}

export interface RefundResult {
  amount: string;
  partial: boolean;
  ticketIds: string[];
}

export interface PaymentIssue {
  paymentId: string;
  providerPaymentId: string | null;
  status: PaymentStatus;
  failureCode: string | null;
  amount: string;
  refundedAmount: string;
  paidAt: string | null;
  createdAt: string;
  pendingRefund: { id: string; amount: string; createdAt: string } | null;
  venue: { id: string; name: string; date: string | null } | null;
  buyer: { name: string; phone: string; email: string | null } | null;
  tickets: Array<{ id: string; status: TicketStatus; zoneName: string | null; price: string }>;
}

export interface PaymentStatusResponse {
  paymentId: string;
  status: PaymentStatus;
  amount: string;
  paidAt: string | null;
  failureCode: string | null;
  ticketStatus: TicketStatus | null;
  ticketsConfirmed: boolean;
}

export class PaymentService {
  // Per-payment throttle for syncFromProvider, so a poll-happy frontend can't hammer
  // the bank API. In-memory only — fine for a single instance; see TZ §A7(д) if this
  // ever needs to survive across instances (would need a lastSyncedAt DB column instead).
  private readonly lastSyncAttempt = new Map<string, number>();

  constructor(private readonly deps: PaymentServiceDeps) {}

  async createPaymentForTicket(ticketId: string): Promise<CreatePaymentOutcome> {
    const ticket = await this.deps.prisma.ticket.findUnique({ where: { id: ticketId }, include: { venue: { select: { cancelled: true, date: true } } } });
    if (ticket?.venue && (ticket.venue.cancelled || (ticket.venue.date && ticket.venue.date <= eventCutoff()))) {
      throw new PaymentError(409, 'Event is closed', ErrorCodes.EVENT_NOT_AVAILABLE);
    }
    if (!ticket) {
      throw new PaymentError(404, 'Ticket not found', ErrorCodes.TICKET_NOT_FOUND);
    }
    if (ticket.status === 'CONFIRMED') {
      throw new PaymentError(409, 'Payment already completed', ErrorCodes.PAYMENT_ALREADY_COMPLETED);
    }
    if (ticket.status !== 'BOOKED') {
      throw new PaymentError(409, 'Ticket is not available for payment', ErrorCodes.VALIDATION_ERROR);
    }
    if (ticket.expiresAt && ticket.expiresAt <= new Date()) {
      throw new PaymentError(409, 'Booking has expired');
    }

    const checkoutId = ticket.groupId ?? ticket.id;
    const tickets = await this.getCheckoutTickets(checkoutId);
    if (tickets.some(t => t.status !== 'BOOKED')) {
      throw new PaymentError(409, 'Checkout is not in payable state');
    }

    const existing = await this.deps.prisma.payment.findFirst({
      where: {
        checkoutId,
        status: { in: [...ACTIVE_PAYMENT_STATUSES] },
      },
    });
    if (existing) {
      return { payment: this.toCreateResponse(existing), reused: true };
    }

    const amount = sumAmounts(tickets.map(t => t.price));
    if (!new Prisma.Decimal(amount).greaterThan(0)) {
      // A free checkout (100% promo) is confirmed at registration and never reaches
      // the bank: the gateway accepts a 0.00 order but never completes it.
      throw new PaymentError(409, 'Payment is not required for a free checkout', ErrorCodes.PAYMENT_NOT_REQUIRED);
    }
    // Taken before the bank call: the hosted page cannot outlive startedAt + its lifetime.
    const startedAt = Date.now();
    const holdUntil = this.holdForPayment(tickets, startedAt);

    return this.startPayment(checkoutId, amount, holdUntil, tickets);
  }

  async createGiftPayment(order: { id: string; price: Prisma.Decimal }) {
    const deadline = new Date(Date.now() + this.deps.provider.sessionLifetimeMs + PAYMENT_SESSION_MARGIN_MS);
    return this.startPayment(order.id, formatAmount(order.price), deadline, []);
  }

  private async startPayment(checkoutId: string, amount: string, holdUntil: Date, tickets: { id: string }[]): Promise<CreatePaymentOutcome> {
    const idempotencyKey = `checkout:${checkoutId}:${randomBytes(8).toString('hex')}`;
    const returnToken = randomBytes(24).toString('hex');

    const payment = await this.deps.prisma.payment.create({
      data: {
        checkoutId,
        provider: this.deps.provider.name,
        idempotencyKey,
        amount,
        status: 'CREATED',
        returnToken,
        expiresAt: holdUntil,
      },
    });

    try {
      const providerResult = await this.deps.provider.createPayment({
        orderId: payment.id,
        amount,
        currency: 'AZN',
        description: `Bir Manat Band checkout ${checkoutId}`,
        returnUrl: `${this.deps.publicAppUrl}/api/payments/return/${returnToken}`,
        webhookUrl: `${this.deps.webhookBaseUrl}/api/webhooks/payments/${this.deps.provider.name}`,
      });

      const [updated] = await this.deps.prisma.$transaction([
        this.deps.prisma.payment.update({
          where: { id: payment.id },
          data: {
            providerPaymentId: providerResult.providerPaymentId,
            redirectUrl: providerResult.redirectUrl,
            status: this.mapProviderStatusToDb(providerResult.status),
          },
        }),
        // Hold the seats for as long as the bank page can still take the money.
        this.deps.prisma.ticket.updateMany({
          where: { id: { in: tickets.map(t => t.id) }, status: 'BOOKED' },
          data: { expiresAt: holdUntil },
        }),
      ]);

      return { payment: this.toCreateResponse(updated), reused: false };
    } catch (err) {
      void this.diagnostic(payment.id, 'Ошибка создания платежа · ' + errorSummary(err));
      await this.deps.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED', failureCode: 'PROVIDER_ERROR' },
      });
      throw err;
    }
  }

  /**
   * The booking must outlive the bank's hosted page, or a buyer could pay for seats
   * that were already released. The extension is bounded: at most one page lifetime
   * past the nominal hold, so cancelling and paying again cannot hold seats forever.
   */
  private holdForPayment(tickets: Array<{ expiresAt: Date | null; bookedAt: Date }>, startedAt: number): Date {
    const sessionEnd = startedAt + this.deps.provider.sessionLifetimeMs + PAYMENT_SESSION_MARGIN_MS;
    const current = Math.min(...tickets.map(t => t.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY));
    const bookedAt = Math.min(...tickets.map(t => t.bookedAt.getTime()));
    const cap = bookedAt + this.deps.bookingHoldMs + this.deps.provider.sessionLifetimeMs + PAYMENT_SESSION_MARGIN_MS;
    const wanted = Number.isFinite(current) ? Math.max(current, sessionEnd) : sessionEnd;
    return new Date(Math.min(wanted, cap));
  }

  private async diagnostic(paymentId: string, event: string, oncePerMinute = false) {
    try {
      const id = oncePerMinute ? paymentId + '-' + Math.floor(Date.now() / 60000) : undefined;
      await this.deps.prisma.paymentDiagnostic.createMany({
        data: [{ id, paymentId, event }], skipDuplicates: true,
      });
    } catch (err) {
      console.error('[payment-diagnostic]', paymentId, err);
    }
  }

  async getReturnRedirect(returnToken: string): Promise<string> {
    const payment = await this.deps.prisma.payment.findUnique({
      where: { returnToken },
    });
    if (!payment) {
      throw new PaymentError(404, 'Return token not found', ErrorCodes.PAYMENT_NOT_FOUND);
    }

    void this.diagnostic(payment.id, 'Переход по ссылке возврата из банка');
    // Best-effort: sync status now so the first status poll after the redirect already
    // sees the outcome, instead of waiting for the next cron tick. Never let a failure
    // here break the redirect itself.
    //
    // Note: the bank appends its own ?ID=&STATUS= to this return URL. Those are NOT read
    // here or anywhere else — they arrive via the user's browser and are trivially
    // forgeable. The payment is identified solely by returnToken from the path. The bank's
    // docs themselves warn STATUS can be stale; GET /order/{id} is the only source of truth.
    try {
      await this.syncFromProvider(payment.id);
    } catch (err) {
      console.error(`[return] sync failed for payment ${payment.id}:`, err);
    }

    const frontendUrl = process.env.PUBLIC_FRONTEND_URL ?? process.env.PUBLIC_APP_URL ?? 'http://localhost:5173';
    const url = new URL(payment.checkoutId.startsWith('gift_') ? '/gift-cards' : '/ticket', frontendUrl);
    url.searchParams.set('id', payment.checkoutId);
    url.searchParams.set('paymentId', payment.id);
    url.searchParams.set('returnToken', returnToken);
    url.searchParams.set('checkoutId', payment.checkoutId);
    return url.toString();
  }

  async getPaymentStatus(paymentId: string, returnToken: string): Promise<PaymentStatusResponse> {
    let payment = await this.deps.prisma.payment.findFirst({
      where: { id: paymentId, returnToken },
    });
    if (!payment) {
      throw new PaymentError(404, 'Payment not found', ErrorCodes.PAYMENT_NOT_FOUND);
    }

    // Providers without webhooks (Kapital TXPG) never push us an update — this poll
    // endpoint is the only place status gets refreshed after the user returns from the
    // hosted payment page. Throttled internally (syncFromProvider), safe on every call.
    if (!this.deps.provider.supportsWebhooks && this.isSyncable(payment)) {
      await this.syncFromProvider(payment.id);
      payment = (await this.deps.prisma.payment.findUnique({ where: { id: payment.id } })) ?? payment;
    }

    const tickets = await this.getCheckoutTickets(payment.checkoutId);
    const mainTicket = tickets[0];
    // every() on an empty array is true — a checkout whose tickets were all
    // deleted must not be reported as paid & confirmed to the poller.
    const ticketsConfirmed = tickets.length > 0 && tickets.every(t => t.status === 'CONFIRMED');

    return {
      paymentId: payment.id,
      status: payment.status,
      amount: formatAmount(payment.amount),
      paidAt: payment.paidAt?.toISOString() ?? null,
      failureCode: payment.failureCode,
      ticketStatus: mainTicket?.status ?? null,
      ticketsConfirmed,
    };
  }

  async handleWebhook(
    providerName: string,
    rawBody: Buffer,
    headers: IncomingHttpHeaders,
  ): Promise<{ processed: boolean; paymentId?: string }> {
    if (providerName !== this.deps.provider.name) {
      throw new PaymentError(404, 'Unknown payment provider');
    }
    if (!this.deps.provider.supportsWebhooks || !this.deps.provider.verifyAndParseWebhook) {
      throw new PaymentError(404, 'Provider does not support webhooks');
    }

    let event: WebhookEvent;
    try {
      event = this.deps.provider.verifyAndParseWebhook(rawBody, headers);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid webhook';
      if (/signature/i.test(message)) {
        throw new PaymentError(400, 'Invalid webhook signature', ErrorCodes.INVALID_WEBHOOK_SIGNATURE);
      }
      throw new PaymentError(400, message, ErrorCodes.VALIDATION_ERROR);
    }

    logScope('webhook', 'payment webhook received', {
      provider: providerName,
      providerEventId: event.providerEventId,
      orderId: event.orderId,
      status: event.status,
    });

    const existingEvent = await this.deps.prisma.paymentWebhookEvent.findUnique({
      where: {
        provider_providerEventId: {
          provider: providerName,
          providerEventId: event.providerEventId,
        },
      },
    });
    if (existingEvent?.processedAt) {
      logScope('webhook', 'duplicate webhook ignored', {
        providerEventId: event.providerEventId,
        paymentId: existingEvent.paymentId,
      });
      return { processed: false, paymentId: existingEvent.paymentId ?? undefined };
    }

    const payment = await this.deps.prisma.payment.findFirst({
      where: {
        OR: [
          { id: event.orderId },
          { providerPaymentId: event.providerPaymentId },
        ],
      },
    });
    if (!payment) {
      throw new PaymentError(404, 'Payment not found for webhook', ErrorCodes.PAYMENT_NOT_FOUND);
    }

    if (!amountsEqual(formatAmount(payment.amount), event.amount)) {
      throw new PaymentError(400, 'Webhook amount mismatch', ErrorCodes.PAYMENT_AMOUNT_MISMATCH);
    }

    await this.deps.prisma.paymentWebhookEvent.upsert({
      where: {
        provider_providerEventId: {
          provider: providerName,
          providerEventId: event.providerEventId,
        },
      },
      create: {
        provider: providerName,
        providerEventId: event.providerEventId,
        paymentId: payment.id,
        payload: event.rawPayload as Prisma.InputJsonValue,
      },
      update: {},
    });

    await this.applyWebhookEvent(payment.id, event);

    await this.deps.prisma.paymentWebhookEvent.update({
      where: {
        provider_providerEventId: {
          provider: providerName,
          providerEventId: event.providerEventId,
        },
      },
      data: { processedAt: new Date(), paymentId: payment.id },
    });

    return { processed: true, paymentId: payment.id };
  }

  async expireStaleBookings(): Promise<number> {
    return expireBookings(this.deps.prisma);
  }

  async expireStalePayments(): Promise<number> {
    return expirePayments(this.deps.prisma);
  }

  /**
   * Polls the provider for every payment whose outcome can still change: open
   * sessions (CREATED/PROCESSING — Kapital orders sit in CREATED until paid) and
   * EXPIRED sessions with a bank order inside LATE_PAYMENT_WINDOW_MS, where the
   * customer may have paid on a hosted page that outlived our hold.
   */
  async reconcilePendingPayments(): Promise<number> {
    const pending = await this.deps.prisma.payment.findMany({
      where: {
        providerPaymentId: { not: null },
        OR: [
          { status: { in: [...ACTIVE_PAYMENT_STATUSES] } },
          { status: 'EXPIRED', createdAt: { gte: new Date(Date.now() - LATE_PAYMENT_WINDOW_MS) } },
        ],
      },
    });

    // Counts payments whose status actually changed: an expired session still
    // inside the late-payment window is re-polled every minute and usually isn't.
    let changed = 0;
    for (const payment of pending) {
      if (!(await this.pollProvider(payment.id, payment.providerPaymentId, 'reconcile'))) continue;
      const after = await this.deps.prisma.payment.findUnique({ where: { id: payment.id }, select: { status: true } });
      if (after && after.status !== payment.status) changed++;
    }
    return changed;
  }

  /**
   * Expiry pass for the cron. A webhook-less provider gets one last poll of every
   * session that is about to expire, so a payment made in the final seconds of the
   * hold confirms the booking instead of racing the expiry job.
   */
  async runExpiry(): Promise<{ expiredBookings: number; expiredPayments: number }> {
    if (!this.deps.provider.supportsWebhooks) {
      const due = await this.deps.prisma.payment.findMany({
        where: {
          status: { in: [...ACTIVE_PAYMENT_STATUSES] },
          providerPaymentId: { not: null },
          expiresAt: { lte: new Date() },
        },
        select: { id: true, providerPaymentId: true },
      });
      for (const payment of due) {
        await this.pollProvider(payment.id, payment.providerPaymentId, 'expiry');
      }
    }
    const expiredPayments = await expirePayments(this.deps.prisma);
    const expiredBookings = await expireBookings(this.deps.prisma);
    return { expiredBookings, expiredPayments };
  }

  /** Returns true when the provider reported a terminal state that was applied. */
  private async pollProvider(paymentId: string, providerPaymentId: string | null, scope: string): Promise<boolean> {
    if (!providerPaymentId) return false;
    try {
      const state = await this.deps.provider.getPaymentStatus(providerPaymentId);
      if (!PROVIDER_TERMINAL_STATUSES.includes(state.status)) return false;
      await this.applyProviderState(paymentId, state);
      return true;
    } catch (err) {
      void this.diagnostic(paymentId, 'Ошибка проверки статуса платежа · ' + scope + ' · ' + errorSummary(err), true);
      console.error(`[${scope}] payment ${paymentId}:`, err);
      return false;
    }
  }

  private isSyncable(payment: { status: PaymentStatus; providerPaymentId: string | null; createdAt: Date }): boolean {
    if (!payment.providerPaymentId) return false;
    if ((ACTIVE_PAYMENT_STATUSES as readonly string[]).includes(payment.status)) return true;
    return payment.status === 'EXPIRED' && payment.createdAt.getTime() >= Date.now() - LATE_PAYMENT_WINDOW_MS;
  }

  /**
   * Single-payment counterpart to reconcilePendingPayments, used by getPaymentStatus and
   * getReturnRedirect so a webhook-less provider's status is refreshed synchronously on
   * request instead of waiting up to 10 minutes for the next cron tick. Throttled per
   * payment (SYNC_THROTTLE_MS) so a poll-happy frontend can't hammer the bank API.
   */
  private async syncFromProvider(paymentId: string): Promise<void> {
    const now = Date.now();
    const last = this.lastSyncAttempt.get(paymentId) ?? 0;
    if (now - last < SYNC_THROTTLE_MS) {
      return;
    }
    this.lastSyncAttempt.set(paymentId, now);
    if (this.lastSyncAttempt.size > 10_000) {
      for (const [id, ts] of this.lastSyncAttempt) {
        if (now - ts > 60_000) this.lastSyncAttempt.delete(id);
      }
    }

    const payment = await this.deps.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || !this.isSyncable(payment)) return;

    await this.pollProvider(paymentId, payment.providerPaymentId, 'sync');
  }

  private async applyWebhookEvent(paymentId: string, event: WebhookEvent): Promise<void> {
    await this.deps.prisma.$transaction(async tx => {
      const payment = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!payment) return;

      // Late success after we already expired the session: money may have moved, but
      // the hold is over — never confirm seats. Flag for a human refund.
      if (payment.status === 'EXPIRED' && event.status === 'SUCCEEDED') {
        await this.confirmCheckoutOnSuccess(tx, payment.checkoutId, payment.id, event.paidAt);
        return;
      }

      if ((TERMINAL_PAYMENT_STATUSES as readonly string[]).includes(payment.status)) {
        return;
      }

      const dbStatus = this.mapProviderStatusToDb(event.status);

      if (dbStatus === 'SUCCEEDED') {
        await this.confirmCheckoutOnSuccess(tx, payment.checkoutId, payment.id, event.paidAt);
        return;
      }

      await tx.payment.update({
        where: { id: paymentId },
        // paidAt is the capture time and belongs to a success only: a declined
        // order's finishTime is when the hosted page closed, not a payment.
        data: {
          status: dbStatus,
          failureCode: event.failureCode,
        },
      });
    });
  }

  /**
   * Was previously blind to the amount the provider actually reported: it discarded
   * state.amount and always substituted the DB's own amount before handing off to
   * applyWebhookEvent, which itself does no amount check on the reconcile path (only
   * handleWebhook's real-webhook path validates amount, at line ~199). That was tolerable
   * while every provider spoke webhooks and that check ran; for Kapital this reconcile/sync
   * path is the *only* path, so the amount check has to live here now. See TZ §A7(в).
   */
  private async applyProviderState(paymentId: string, state: ProviderPaymentState): Promise<void> {
    const payment = await this.deps.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) return;
    if (payment.status === 'SUCCEEDED' || payment.status === 'REQUIRES_REVIEW') return;

    if (!amountsEqual(formatAmount(payment.amount), state.amount)) {
      // Money may have already moved on the bank's side — this is for a human to look
      // at, not for us to guess and either confirm a short payment or cancel a paid one.
      console.error(
        `[reconcile] amount mismatch for payment ${paymentId}: db=${formatAmount(payment.amount)} provider=${state.amount}`,
      );
      await this.deps.prisma.payment.update({
        where: { id: paymentId },
        data: { status: 'REQUIRES_REVIEW', failureCode: 'AMOUNT_MISMATCH' },
      });
      return;
    }

    const event: WebhookEvent = {
      providerEventId: `reconcile_${paymentId}_${Date.now()}`,
      providerPaymentId: payment.providerPaymentId ?? '',
      orderId: paymentId,
      amount: state.amount,
      currency: 'AZN',
      status: state.status,
      paidAt: state.paidAt,
      failureCode: state.failureCode,
      rawPayload: { source: 'reconciliation' },
    };

    await this.applyWebhookEvent(paymentId, event);
  }

  private async confirmCheckoutOnSuccess(
    tx: Prisma.TransactionClient,
    checkoutId: string,
    paymentId: string,
    paidAt: string | null,
  ): Promise<void> {
    if (checkoutId.startsWith('gift_')) {
      const issuedAt = new Date();
      const order = await tx.giftOrder.findUniqueOrThrow({ where: { id: checkoutId } });
      if (order.issuedAt) return;
      // Relative expiry, like a fixed date, includes the entire last calendar day in Baku (UTC+4).
      const day = 86_400_000;
      const offset = 4 * 3_600_000;
      const until = order.days
        ? new Date((Math.floor((issuedAt.getTime() + offset) / day) + order.days + 1) * day - offset - 1)
        : order.until;
      if (!until || until <= issuedAt) {
        await tx.payment.update({ where: { id: paymentId }, data: { status: 'REQUIRES_REVIEW', paidAt: issuedAt, failureCode: 'GIFT_EXPIRED' } });
        return;
      }
      const code = 'GIFT-' + randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g)!.join('-');
      const issued = await tx.giftOrder.updateMany({ where: { id: checkoutId, issuedAt: null }, data: { issuedAt, until, code } });
      if (!issued.count) return;
      await tx.payment.update({ where: { id: paymentId }, data: { status: 'SUCCEEDED', paidAt: issuedAt } });
      await tx.emailJob.create({ data: { type: 'GIFT_CERTIFICATE', checkoutId, recipient: order.email, status: 'PENDING' } });
      return;
    }
    const tickets = await tx.ticket.findMany({
      where: {
        OR: [{ id: checkoutId }, { groupId: checkoutId }],
      },
    });
    // The provider's capture time, not the moment we happened to poll: a payment made
    // inside the hold but noticed by the cron minutes later must still confirm.
    const now = paidAt ? new Date(paidAt) : new Date();
    const payment = await tx.payment.findUnique({ where: { id: paymentId } });

    const holdLapsed = tickets.some(t => t.expiresAt !== null && t.expiresAt.getTime() <= now.getTime())
      || Boolean(payment?.expiresAt && payment.expiresAt.getTime() <= now.getTime());
    const allBooked = tickets.every(t => t.status === 'BOOKED');
    const hasExpired = tickets.some(t => t.status === 'EXPIRED');
    const hasConfirmedByOther = tickets.some(
      t => t.status === 'CONFIRMED' && t.confirmationSource !== 'PAYMENT',
    );

    if (hasExpired || holdLapsed) {
      if (holdLapsed) {
        // Release only seats whose own hold is over. A booking that is still held
        // (only this payment session expired) stays bookable for a fresh payment.
        await tx.ticket.updateMany({
          where: {
            OR: [{ id: checkoutId }, { groupId: checkoutId }],
            status: 'BOOKED',
            expiresAt: { lte: new Date() },
          },
          data: { status: 'EXPIRED' },
        });
      }
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'REQUIRES_REVIEW',
          paidAt: now,
          failureCode: 'HOLD_EXPIRED',
        },
      });
      return;
    }

    if (!allBooked) {
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'REQUIRES_REVIEW',
          paidAt: now,
        },
      });
      return;
    }

    if (hasConfirmedByOther) {
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'REQUIRES_REVIEW',
          paidAt: now,
        },
      });
      return;
    }

    const inventoryOk = await this.checkInventoryAvailable(tx, tickets);
    if (!inventoryOk) {
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'REQUIRES_REVIEW',
          paidAt: now,
        },
      });
      return;
    }

    await tx.payment.update({
      where: { id: paymentId },
      data: {
        status: 'SUCCEEDED',
        paidAt: now,
      },
    });

    const updated = await tx.ticket.updateMany({
      where: {
        OR: [{ id: checkoutId }, { groupId: checkoutId }],
        status: 'BOOKED',
      },
      data: {
        status: 'CONFIRMED',
        confirmationSource: 'PAYMENT',
        confirmedAt: now,
      },
    });

    if (updated.count > 0) {
      await enqueueTicketConfirmedEmail(tx, checkoutId, tickets);
      await enqueueMetaPurchase(tx, paymentId);
    }
  }

  private async checkInventoryAvailable(
    tx: Prisma.TransactionClient,
    tickets: Array<{ id: string; seatId: string | null; tableId: string | null; zoneId: string }>,
  ): Promise<boolean> {
    for (const ticket of tickets) {
      if (ticket.seatId) {
        const conflict = await tx.ticket.findFirst({
          where: {
            seatId: ticket.seatId,
            status: { in: ACTIVE_TICKET_STATUSES },
            id: { not: ticket.id },
          },
        });
        if (conflict) return false;
      }
    }
    return true;
  }

  /**
   * Refund the paid amount of the given tickets. They must belong to one checkout
   * that has a succeeded card payment. A subset of a group is a partial refund: the
   * bank is called once with the sum of those ticket prices (Kapital `type:
   * "Refund"`), and only those tickets become REFUNDED.
   *
   * Two phases, because the bank call must never sit inside a DB transaction: a
   * timeout there rolled the transaction back although the bank had already
   * returned the money. Phase one reserves the amount under a row lock and records
   * a PENDING refund; the bank is called outside any transaction; phase two settles
   * the refund. An unknown outcome leaves it PENDING, which blocks another refund
   * of the payment until reconcilePendingRefunds() settles it from the bank's data.
   */
  async refundTickets(
    ticketIds: string[],
    actorId: string | null = null,
    /** The admin confirmed a second time that guests who already came in still get their money back. */
    options: { allowCheckedIn?: boolean } = {},
  ): Promise<RefundResult> {
    const uniqueIds = [...new Set(ticketIds)].sort();
    if (uniqueIds.length === 0) {
      throw new PaymentError(400, 'Не выбраны билеты для возврата', ErrorCodes.VALIDATION_ERROR);
    }

    const tickets = await this.deps.prisma.ticket.findMany({
      where: { id: { in: uniqueIds } },
    });
    if (tickets.length !== uniqueIds.length) {
      throw new PaymentError(404, 'Билет не найден', ErrorCodes.TICKET_NOT_FOUND);
    }

    const checkoutIds = new Set(tickets.map(t => t.groupId ?? t.id));
    if (checkoutIds.size !== 1) {
      throw new PaymentError(400, 'Билеты должны быть из одного заказа', ErrorCodes.VALIDATION_ERROR);
    }
    const checkoutId = [...checkoutIds][0];

    const payment = await this.deps.prisma.payment.findFirst({
      where: {
        checkoutId,
        status: 'SUCCEEDED',
        providerPaymentId: { not: null },
      },
      orderBy: { paidAt: 'desc' },
    });
    if (!payment?.providerPaymentId) {
      throw new PaymentError(
        409,
        'По этому билету нет успешной оплаты картой — вернуть деньги нельзя',
        ErrorCodes.REFUND_NOT_AVAILABLE,
      );
    }
    this.assertRefundSupported();

    const refundAmount = sumAmounts(tickets.map(t => t.price));

    const refundId = await this.deps.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Ticket" WHERE id IN (${Prisma.join(uniqueIds)}) FOR UPDATE`;

      const fresh = await tx.ticket.findMany({ where: { id: { in: uniqueIds } } });
      if (fresh.length !== uniqueIds.length) {
        throw new PaymentError(404, 'Билет не найден', ErrorCodes.TICKET_NOT_FOUND);
      }
      for (const ticket of fresh) {
        if ((ticket.groupId ?? ticket.id) !== checkoutId) {
          throw new PaymentError(400, 'Билеты должны быть из одного заказа', ErrorCodes.VALIDATION_ERROR);
        }
        if (ticket.checkedIn && !options.allowCheckedIn) {
          throw new PaymentError(
            409,
            'Гость по этому билету уже прошёл на концерт — подтвердите возврат ещё раз',
            ErrorCodes.TICKET_ALREADY_CHECKED_IN,
          );
        }
        if (ticket.status !== 'CONFIRMED') {
          throw new PaymentError(
            409,
            'Вернуть можно только подтверждённый билет',
            ErrorCodes.REFUND_NOT_ALLOWED,
          );
        }
      }

      return this.reserveRefund(tx, payment.id, refundAmount, uniqueIds, actorId);
    });

    return this.executeRefund(refundId);
  }

  /**
   * Return the whole remaining amount of a payment flagged REQUIRES_REVIEW — money
   * taken without a confirmed booking (paid after the hold, amount mismatch, seat
   * conflict). Tickets are left as they are: they were never confirmed by it.
   */
  async refundReviewPayment(paymentId: string, actorId: string | null = null): Promise<RefundResult> {
    this.assertRefundSupported();

    const refundId = await this.deps.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`;
      const payment = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!payment) {
        throw new PaymentError(404, 'Платёж не найден', ErrorCodes.PAYMENT_NOT_FOUND);
      }
      if (payment.status !== 'REQUIRES_REVIEW' || !payment.providerPaymentId) {
        throw new PaymentError(
          409,
          'Вернуть целиком можно только оплату, которая требует проверки',
          ErrorCodes.REFUND_NOT_ALLOWED,
        );
      }
      const remaining = new Prisma.Decimal(payment.amount).sub(payment.refundedAmount);
      if (!remaining.greaterThan(0)) {
        throw new PaymentError(409, 'Эта оплата уже возвращена', ErrorCodes.REFUND_EXCEEDS_PAYMENT);
      }
      return this.reserveRefund(tx, payment.id, remaining.toFixed(4), [], actorId);
    });

    return this.executeRefund(refundId);
  }

  /**
   * Settles refunds left PENDING by an unknown bank outcome, by comparing the bank's
   * own approved Refund transactions with what we have recorded as succeeded.
   */
  async reconcilePendingRefunds(): Promise<number> {
    const now = Date.now();
    const pending = await this.deps.prisma.paymentRefund.findMany({
      where: { status: 'PENDING', createdAt: { lte: new Date(now - REFUND_SETTLE_DELAY_MS) } },
      include: { payment: true },
    });

    let settled = 0;
    for (const refund of pending) {
      const providerPaymentId = refund.payment.providerPaymentId;
      if (!providerPaymentId) continue;
      try {
        const state = await this.deps.provider.getPaymentStatus(providerPaymentId);
        if (state.refundedAmount === null) continue;

        const recorded = await this.deps.prisma.paymentRefund.aggregate({
          where: { paymentId: refund.paymentId, status: 'SUCCEEDED' },
          _sum: { amount: true },
        });
        const executedByBank = new Prisma.Decimal(state.refundedAmount);
        const unaccounted = executedByBank.sub(recorded._sum.amount ?? 0);

        if (unaccounted.greaterThanOrEqualTo(refund.amount)) {
          await this.settleRefund(refund.id, { outcome: 'SUCCEEDED', approvalCode: null, pmoResultCode: null });
          settled++;
        } else if (unaccounted.isZero() && now - refund.createdAt.getTime() >= REFUND_FAIL_AFTER_MS) {
          await this.settleRefund(refund.id, { outcome: 'FAILED', reason: 'Банк не провёл возврат' });
          settled++;
        } else if (!unaccounted.isZero()) {
          console.error(
            `[refund-reconcile] refund ${refund.id}: bank refunded ${executedByBank.toFixed(4)}, ` +
              `recorded ${new Prisma.Decimal(recorded._sum.amount ?? 0).toFixed(4)}, pending ${formatAmount(refund.amount)} — needs a human`,
          );
        }
      } catch (err) {
        console.error(`[refund-reconcile] refund ${refund.id}:`, err);
      }
    }
    return settled;
  }

  /**
   * Payments the organiser must act on: money taken without a confirmed booking
   * (REQUIRES_REVIEW, not yet refunded) and refunds stuck on an unknown bank outcome.
   * `venueIds` null means every event (Super Admin).
   */
  async listPaymentIssues(venueIds: string[] | null): Promise<PaymentIssue[]> {
    const payments = await this.deps.prisma.payment.findMany({
      where: {
        OR: [{ status: 'REQUIRES_REVIEW' }, { refunds: { some: { status: 'PENDING' } } }],
      },
      include: { refunds: { where: { status: 'PENDING' } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    const open = payments.filter(
      p => p.refunds.length > 0 || new Prisma.Decimal(p.refundedAmount).lessThan(p.amount),
    );
    if (open.length === 0) return [];

    const checkoutIds = open.map(p => p.checkoutId);
    const tickets = await this.deps.prisma.ticket.findMany({
      where: { OR: [{ id: { in: checkoutIds } }, { groupId: { in: checkoutIds } }] },
      include: { venue: { select: { id: true, name: true, date: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const byCheckout = new Map<string, typeof tickets>();
    for (const ticket of tickets) {
      const key = ticket.groupId ?? ticket.id;
      byCheckout.set(key, [...(byCheckout.get(key) ?? []), ticket]);
    }

    const issues: PaymentIssue[] = [];
    for (const payment of open) {
      const group = byCheckout.get(payment.checkoutId) ?? [];
      const main = group[0];
      if (venueIds && (!main || !venueIds.includes(main.venueId))) continue;
      const pendingRefund = payment.refunds[0];
      issues.push({
        paymentId: payment.id,
        providerPaymentId: payment.providerPaymentId,
        status: payment.status,
        failureCode: payment.failureCode,
        amount: formatAmount(payment.amount),
        refundedAmount: formatAmount(payment.refundedAmount),
        paidAt: payment.paidAt?.toISOString() ?? null,
        createdAt: payment.createdAt.toISOString(),
        pendingRefund: pendingRefund
          ? {
              id: pendingRefund.id,
              amount: formatAmount(pendingRefund.amount),
              createdAt: pendingRefund.createdAt.toISOString(),
            }
          : null,
        venue: main ? { id: main.venue.id, name: main.venue.name, date: main.venue.date?.toISOString() ?? null } : null,
        buyer: main ? { name: main.name, phone: main.phone, email: main.email } : null,
        tickets: group.map(t => ({
          id: t.id,
          status: t.status,
          zoneName: t.zoneName,
          price: formatAmount(t.price),
        })),
      });
    }
    return issues;
  }

  private assertRefundSupported(): void {
    if (!this.deps.provider.refundPayment) {
      throw new PaymentError(
        501,
        'Платёжный провайдер не умеет возвращать деньги',
        ErrorCodes.REFUND_NOT_AVAILABLE,
      );
    }
  }

  /** Phase one: called inside a transaction that already holds the payment row lock. */
  private async reserveRefund(
    tx: Prisma.TransactionClient,
    paymentId: string,
    amount: string,
    ticketIds: string[],
    actorId: string | null,
  ): Promise<string> {
    const inFlight = await tx.paymentRefund.findFirst({ where: { paymentId, status: 'PENDING' } });
    if (inFlight) {
      throw new PaymentError(
        409,
        'По этой оплате уже идёт возврат — дождитесь ответа банка',
        ErrorCodes.REFUND_IN_PROGRESS,
      );
    }

    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const adding = new Prisma.Decimal(amount);
    if (!adding.greaterThan(0)) {
      throw new PaymentError(409, 'Нечего возвращать: сумма билетов равна нулю', ErrorCodes.REFUND_NOT_ALLOWED);
    }
    const next = new Prisma.Decimal(payment.refundedAmount).add(adding);
    if (next.greaterThan(payment.amount)) {
      throw new PaymentError(409, 'Сумма возврата больше остатка оплаты', ErrorCodes.REFUND_EXCEEDS_PAYMENT);
    }

    // refundedAmount includes the reservation, so a parallel refund sees the
    // remaining balance already reduced; a failed refund gives it back.
    await tx.payment.update({ where: { id: paymentId }, data: { refundedAmount: next } });
    const refund = await tx.paymentRefund.create({
      data: { paymentId, amount, ticketIds, partial: false, status: 'PENDING', actorId },
    });
    return refund.id;
  }

  /** Bank call, outside any transaction, then phase two. */
  private async executeRefund(refundId: string): Promise<RefundResult> {
    const refund = await this.deps.prisma.paymentRefund.findUniqueOrThrow({
      where: { id: refundId },
      include: { payment: true },
    });
    const providerPaymentId = refund.payment.providerPaymentId!;
    const amount = formatAmount(refund.amount);

    let result: { approvalCode: string | null; pmoResultCode: string | null };
    try {
      result = await this.deps.provider.refundPayment!(providerPaymentId, amount);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      if (err instanceof RefundDeclinedError) {
        console.error(`[refund] bank declined refund ${refundId} of payment ${refund.paymentId}: ${detail}`);
        await this.settleRefund(refundId, { outcome: 'FAILED', reason: detail });
        throw new PaymentError(502, 'Банк отклонил возврат', ErrorCodes.REFUND_FAILED);
      }
      console.error(`[refund] unknown outcome of refund ${refundId} of payment ${refund.paymentId}: ${detail}`);
      throw new PaymentError(
        502,
        'Банк не ответил. Возврат будет сверен с банком автоматически — не повторяйте его',
        ErrorCodes.REFUND_PENDING,
      );
    }

    return this.settleRefund(refundId, { outcome: 'SUCCEEDED', ...result });
  }

  /** Phase two. Idempotent: a refund that is no longer PENDING is returned as is. */
  private async settleRefund(
    refundId: string,
    result:
      | { outcome: 'SUCCEEDED'; approvalCode: string | null; pmoResultCode: string | null }
      | { outcome: 'FAILED'; reason: string },
  ): Promise<RefundResult> {
    return this.deps.prisma.$transaction(async tx => {
      const head = await tx.paymentRefund.findUniqueOrThrow({ where: { id: refundId } });
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${head.paymentId} FOR UPDATE`;
      const refund = await tx.paymentRefund.findUniqueOrThrow({ where: { id: refundId } });
      const amount = formatAmount(refund.amount);

      if (refund.status !== 'PENDING') {
        return { amount, partial: refund.partial, ticketIds: refund.ticketIds };
      }

      if (result.outcome === 'FAILED') {
        const payment = await tx.payment.findUniqueOrThrow({ where: { id: refund.paymentId } });
        await tx.payment.update({
          where: { id: refund.paymentId },
          data: { refundedAmount: new Prisma.Decimal(payment.refundedAmount).sub(refund.amount) },
        });
        await tx.paymentRefund.update({
          where: { id: refundId },
          data: { status: 'FAILED', failureReason: result.reason.slice(0, 500), resolvedAt: new Date() },
        });
        return { amount, partial: refund.partial, ticketIds: refund.ticketIds };
      }

      if (refund.ticketIds.length > 0) {
        await tx.ticket.updateMany({
          where: { id: { in: refund.ticketIds }, status: 'CONFIRMED' },
          data: { status: 'REFUNDED' },
        });
      }
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: refund.paymentId } });
      const remaining = await tx.ticket.count({
        where: { OR: [{ id: payment.checkoutId }, { groupId: payment.checkoutId }], status: 'CONFIRMED' },
      });
      const partial = refund.ticketIds.length > 0 && remaining > 0;

      await tx.paymentRefund.update({
        where: { id: refundId },
        data: {
          status: 'SUCCEEDED',
          approvalCode: result.approvalCode,
          pmoResultCode: result.pmoResultCode,
          partial,
          resolvedAt: new Date(),
        },
      });
      return { amount, partial, ticketIds: refund.ticketIds };
    });
  }

  private async getCheckoutTickets(checkoutId: string) {
    return this.deps.prisma.ticket.findMany({
      where: {
        OR: [{ id: checkoutId }, { groupId: checkoutId }],
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  private mapProviderStatusToDb(status: ProviderPaymentStatus): PaymentStatus {
    switch (status) {
      case 'CREATED':
        return 'CREATED';
      case 'PROCESSING':
        return 'PROCESSING';
      case 'SUCCEEDED':
        return 'SUCCEEDED';
      case 'FAILED':
        return 'FAILED';
      case 'CANCELLED':
        return 'CANCELLED';
      case 'EXPIRED':
        return 'EXPIRED';
      default:
        return 'FAILED';
    }
  }

  private toCreateResponse(payment: {
    id: string;
    redirectUrl: string | null;
    status: PaymentStatus;
    amount: Prisma.Decimal;
    expiresAt: Date | null;
    returnToken: string;
  }): CreatePaymentResponse {
    if (!payment.redirectUrl) {
      throw new PaymentError(500, 'Payment redirect URL is missing');
    }
    return {
      paymentId: payment.id,
      redirectUrl: payment.redirectUrl,
      status: payment.status,
      amount: formatAmount(payment.amount),
      expiresAt: payment.expiresAt?.toISOString() ?? null,
      returnToken: payment.returnToken,
    };
  }
}

export class PaymentError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string = ErrorCodes.INTERNAL_ERROR,
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}

export function resolveCheckoutId(ticket: { id: string; groupId: string | null }): string {
  return ticket.groupId ?? ticket.id;
}
