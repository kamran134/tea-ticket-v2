import { execSync } from 'child_process';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app';
import {
  LATE_PAYMENT_WINDOW_MS,
  PAYMENT_SESSION_MARGIN_MS,
  PaymentService,
  getBookingHoldMs,
} from '../src/services/payments/payment-service';
import {
  createPayment,
  FakeSyncProvider,
  providerState,
  postMockWebhook,
  registerTicket,
  resetDatabase,
  seedVenueWithZone,
} from './helpers';

const prisma = new PrismaClient();
let app: ReturnType<typeof createApp>['app'];

beforeAll(() => {
  execSync('npx prisma migrate deploy', {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'pipe',
  });
  const ctx = createApp({ prisma });
  app = ctx.app;
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

describe('Payment API', () => {
  it('confirms a free checkout (total 0) at registration, without a bank order', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    await prisma.zone.update({ where: { id: zoneId }, data: { price: 0 } });

    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Free Buyer',
        phone: '+994501234567',
        email: 'free@example.com',
        venueId,
        items: [{ zoneId, quantity: 2 }],
      })
      .expect(201);
    expect(res.body.data.status).toBe('CONFIRMED');
    expect(res.body.data.expiresAt).toBeNull();

    const tickets = await prisma.ticket.findMany({ where: { groupId: res.body.data.groupId } });
    expect(tickets).toHaveLength(2);
    for (const ticket of tickets) {
      expect(ticket.status).toBe('CONFIRMED');
      expect(ticket.confirmationSource).toBe('FREE');
      expect(ticket.expiresAt).toBeNull();
    }
    expect(await prisma.emailJob.count({ where: { checkoutId: res.body.data.groupId } })).toBe(1);
    expect(await prisma.payment.count()).toBe(0);

    await request(app).post('/api/payments').send({ ticketId: res.body.data.id }).expect(409);
  });

  it('refuses to open a bank payment for a zero amount', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    await prisma.ticket.update({ where: { id: ticketId }, data: { price: 0 } });

    const res = await request(app).post('/api/payments').send({ ticketId }).expect(409);
    expect(res.body.error.code).toBe('PAYMENT_NOT_REQUIRED');
    expect(await prisma.payment.count()).toBe(0);
  });

  it('creates payment with amount calculated from DB', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    await prisma.zone.update({ where: { id: zoneId }, data: { price: 12.34 } });
    const { ticketId } = await registerTicket(app, venueId, zoneId);

    const payment = await createPayment(app, ticketId);

    expect(payment.amount).toBe('12.3400');
    expect(payment.redirectUrl).toContain('/api/mock-payments/');
  });

  it('returns the same active payment for duplicate create (idempotent)', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);

    const first = await createPayment(app, ticketId);
    const second = await createPayment(app, ticketId);

    expect(second.paymentId).toBe(first.paymentId);
    expect(second.redirectUrl).toBe(first.redirectUrl);
  });

  it('confirms tickets on successful webhook', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);

    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    await postMockWebhook(app, 'mock', {
      eventId: 'evt_success_1',
      event: 'payment.succeeded',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
    }).expect(200);

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.status).toBe('CONFIRMED');
    expect(ticket.confirmationSource).toBe('PAYMENT');
    expect(ticket.confirmedAt).not.toBeNull();

    const updatedPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updatedPayment.status).toBe('SUCCEEDED');
  });

  it('rejects webhook with invalid signature', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    const body = JSON.stringify({
      eventId: 'evt_bad_sig',
      event: 'payment.succeeded',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
    });

    await request(app)
      .post('/api/webhooks/payments/mock')
      .set('Content-Type', 'application/json')
      .set('X-Mock-Payment-Signature', 'invalid')
      .send(body)
      .expect(400)
      .expect(res => {
        expect(res.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
      });
  });

  it('rejects webhook with wrong amount', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    await postMockWebhook(app, 'mock', {
      eventId: 'evt_wrong_amount',
      event: 'payment.succeeded',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: '9999.0000',
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
    }).expect(400)
      .expect(res => {
        expect(res.body.error.code).toBe('PAYMENT_AMOUNT_MISMATCH');
      });
  });

  it('rejects webhook with non-AZN currency', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    await postMockWebhook(app, 'mock', {
      eventId: 'evt_wrong_currency',
      event: 'payment.succeeded',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'USD',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
    }).expect(400);
  });

  it('handles duplicate webhook idempotently', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    const payload = {
      eventId: 'evt_duplicate',
      event: 'payment.succeeded',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
    };

    await postMockWebhook(app, 'mock', payload).expect(200);
    const second = await postMockWebhook(app, 'mock', payload).expect(200);

    expect(second.body.data.processed).toBe(false);

    const events = await prisma.paymentWebhookEvent.count({
      where: { providerEventId: 'evt_duplicate' },
    });
    expect(events).toBe(1);
  });

  it('marks payment REQUIRES_REVIEW when success arrives after booking expired', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    await prisma.ticket.update({
      where: { id: ticketId },
      data: { status: 'EXPIRED' },
    });

    await postMockWebhook(app, 'mock', {
      eventId: 'evt_late_success',
      event: 'payment.succeeded',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
    }).expect(200);

    const updatedPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updatedPayment.status).toBe('REQUIRES_REVIEW');

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.status).toBe('EXPIRED');
  });

  it('does not confirm a still-BOOKED ticket whose hold already elapsed', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    await prisma.ticket.update({
      where: { id: ticketId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    await postMockWebhook(app, 'mock', {
      eventId: 'evt_success_after_hold',
      event: 'payment.succeeded',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
    }).expect(200);

    const updatedPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updatedPayment.status).toBe('REQUIRES_REVIEW');
    expect(updatedPayment.failureCode).toBe('HOLD_EXPIRED');

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.status).toBe('EXPIRED');
  });

  it('polls payment status by id and return token', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);

    const res = await request(app)
      .get(`/api/payments/${payment.paymentId}/status`)
      .query({ token: payment.returnToken })
      .expect(200);

    expect(res.body.data.paymentId).toBe(payment.paymentId);
    expect(res.body.data.status).toBe('CREATED');
  });

  it('does not report a deleted checkout as confirmed', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    await prisma.ticket.delete({ where: { id: ticketId } });

    const res = await request(app)
      .get(`/api/payments/${payment.paymentId}/status`)
      .query({ token: payment.returnToken })
      .expect(200);

    expect(res.body.data.ticketsConfirmed).toBe(false);
    expect(res.body.data.ticketStatus).toBeNull();
  });

  it('does not confirm tickets on failed or cancelled payment', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    await postMockWebhook(app, 'mock', {
      eventId: 'evt_failed',
      event: 'payment.failed',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'FAILED',
    }).expect(200);

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.status).toBe('BOOKED');
    const updated = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updated.status).toBe('FAILED');
  });

  it('ignores a success webhook after a terminal failure', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    await postMockWebhook(app, 'mock', {
      eventId: 'evt_fail_then_success_1',
      event: 'payment.failed',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'FAILED',
    }).expect(200);

    await postMockWebhook(app, 'mock', {
      eventId: 'evt_fail_then_success_2',
      event: 'payment.succeeded',
      paymentId: dbPayment.providerPaymentId,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
    }).expect(200);

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.status).toBe('BOOKED');
    const updated = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updated.status).toBe('FAILED');
  });

  it('echoes X-Request-ID when provided', async () => {
    const res = await request(app)
      .get('/health')
      .set('X-Request-ID', 'qa-corr-1')
      .expect(200);
    expect(res.headers['x-request-id']).toBe('qa-corr-1');
  });
});

/**
 * A webhook-less provider (Kapital TXPG in production) can't rely on the webhook-driven
 * paths above — status only ever arrives via getPaymentStatus(), polled by
 * reconcilePendingPayments (cron) and syncFromProvider (on-demand, from getPaymentStatus
 * and getReturnRedirect). These tests build their own PaymentService around
 * FakeSyncProvider so they exercise that logic through the real HTTP stack without
 * calling the actual bank sandbox. See TZ-KAPITAL-TXPG.md §A7.
 */
describe('Webhook-less provider (Kapital-style)', () => {
  let provider: FakeSyncProvider;
  let paymentService: PaymentService;
  let app: ReturnType<typeof createApp>['app'];

  beforeEach(() => {
    provider = new FakeSyncProvider();
    paymentService = new PaymentService({
      prisma,
      provider,
      publicAppUrl: process.env.PUBLIC_APP_URL!,
      webhookBaseUrl: process.env.PUBLIC_APP_URL!,
      bookingHoldMs: getBookingHoldMs(),
    });
    app = createApp({ prisma, paymentService }).app;
  });

  it('rejects the webhook route with 404 instead of crashing (no verifyAndParseWebhook)', async () => {
    const res = await request(app)
      .post('/api/webhooks/payments/kapital-fake')
      .set('Content-Type', 'application/json')
      .send(Buffer.from('{}'))
      .expect(404);

    // The error envelope is { code, message } since the QA error-code work; the
    // frontend's readError still accepts the older plain-string shape too.
    expect(res.body.error.message).toMatch(/does not support webhooks/i);
  });

  it('reconcilePendingPayments picks up CREATED, not just PROCESSING', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);

    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(dbPayment.status).toBe('CREATED'); // never touched PROCESSING — the old filter would miss this

    provider.nextState = {
      providerPaymentId: dbPayment.providerPaymentId!,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
      failureCode: null,
    };

    const count = await paymentService.reconcilePendingPayments();
    expect(count).toBe(1);

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.status).toBe('CONFIRMED');
  });

  it('flags REQUIRES_REVIEW/AMOUNT_MISMATCH instead of trusting the DB amount blindly', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    provider.nextState = {
      providerPaymentId: dbPayment.providerPaymentId!,
      orderId: payment.paymentId,
      amount: '9999.0000', // does not match payment.amount
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
      failureCode: null,
    };

    await paymentService.reconcilePendingPayments();

    const updated = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updated.status).toBe('REQUIRES_REVIEW');
    expect(updated.failureCode).toBe('AMOUNT_MISMATCH');

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.status).toBe('BOOKED'); // not silently confirmed
  });

  it('GET status syncs from the provider and throttles a second call within the window', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    provider.nextState = {
      providerPaymentId: dbPayment.providerPaymentId!,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'SUCCEEDED',
      paidAt: new Date().toISOString(),
      failureCode: null,
    };

    const first = await request(app)
      .get(`/api/payments/${payment.paymentId}/status`)
      .query({ token: payment.returnToken })
      .expect(200);
    expect(first.body.data.status).toBe('SUCCEEDED');
    expect(provider.statusCallCount).toBe(1);

    // Second call lands well inside the 2s throttle window and must not re-hit the provider.
    await request(app)
      .get(`/api/payments/${payment.paymentId}/status`)
      .query({ token: payment.returnToken })
      .expect(200);
    expect(provider.statusCallCount).toBe(1);
  });

  it('return redirect ignores the bank-appended ?ID=&STATUS= query params', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });

    provider.nextState = {
      providerPaymentId: dbPayment.providerPaymentId!,
      orderId: payment.paymentId,
      amount: payment.amount,
      currency: 'AZN',
      status: 'CREATED',
      paidAt: null,
      failureCode: null,
    };

    const res = await request(app)
      .get(`/api/payments/return/${payment.returnToken}`)
      // A different payment's id + a status the DB never saw — must have zero effect.
      .query({ ID: '999999999', STATUS: 'FullyPaid' })
      .expect(302);

    const location = new URL(res.headers.location);
    expect(location.searchParams.get('paymentId')).toBe(payment.paymentId);
    expect(location.searchParams.get('checkoutId')).toBe(dbPayment.checkoutId);
  });
  async function bookAndPay() {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const payment = await createPayment(app, ticketId);
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    return { ticketId, payment, dbPayment };
  }

  /** Puts the booking and its payment session in the past, as the expiry cron would find them. */
  async function lapseHold(ticketId: string, paymentId: string, msAgo = 60_000) {
    const past = new Date(Date.now() - msAgo);
    await prisma.ticket.update({ where: { id: ticketId }, data: { expiresAt: past } });
    await prisma.payment.update({ where: { id: paymentId }, data: { expiresAt: past } });
    return past;
  }

  it('flags a payment made after the hold expired (late success) instead of losing it', async () => {
    const { ticketId, payment } = await bookAndPay();
    await lapseHold(ticketId, payment.paymentId);
    provider.nextState = providerState({ amount: payment.amount, status: 'CREATED' });
    await paymentService.runExpiry();
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } })).status).toBe('EXPIRED');

    // The bank's hosted page outlived our hold and the buyer paid on it.
    provider.nextState = providerState({ amount: payment.amount, status: 'SUCCEEDED', paidAt: new Date().toISOString() });
    expect(await paymentService.reconcilePendingPayments()).toBe(1);

    const updated = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updated.status).toBe('REQUIRES_REVIEW');
    expect(updated.failureCode).toBe('HOLD_EXPIRED');
    expect(updated.paidAt).not.toBeNull();
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe('EXPIRED');
  });

  it('the buyer returning from the bank after a late payment sees "requires review", not "failed"', async () => {
    const { ticketId, payment } = await bookAndPay();
    await lapseHold(ticketId, payment.paymentId);
    provider.nextState = providerState({ amount: payment.amount, status: 'CREATED' });
    await paymentService.runExpiry();

    provider.nextState = providerState({ amount: payment.amount, status: 'SUCCEEDED', paidAt: new Date().toISOString() });
    await request(app).get(`/api/payments/return/${payment.returnToken}`).expect(302);
    const res = await request(app)
      .get(`/api/payments/${payment.paymentId}/status`)
      .query({ token: payment.returnToken })
      .expect(200);
    expect(res.body.data.status).toBe('REQUIRES_REVIEW');
  });

  it('stops polling an expired session once the late-payment window is over', async () => {
    const { ticketId, payment } = await bookAndPay();
    await lapseHold(ticketId, payment.paymentId);
    provider.nextState = providerState({ amount: payment.amount, status: 'CREATED' });
    await paymentService.runExpiry();
    await prisma.payment.update({
      where: { id: payment.paymentId },
      data: { createdAt: new Date(Date.now() - LATE_PAYMENT_WINDOW_MS - 60_000) },
    });

    const before = provider.statusCallCount;
    await paymentService.reconcilePendingPayments();
    expect(provider.statusCallCount).toBe(before);
  });

  it('confirms a payment made inside the hold even when it is noticed after the hold ended', async () => {
    const { ticketId, payment } = await bookAndPay();
    const holdEnd = await lapseHold(ticketId, payment.paymentId, 30_000);
    // Paid 20 s before the hold ended; nobody polled until the expiry job ran.
    const paidAt = new Date(holdEnd.getTime() - 20_000).toISOString();
    provider.nextState = providerState({ amount: payment.amount, status: 'SUCCEEDED', paidAt });

    const { expiredBookings } = await paymentService.runExpiry();
    expect(expiredBookings).toBe(0);

    const updated = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updated.status).toBe('SUCCEEDED');
    expect(updated.paidAt?.toISOString()).toBe(paidAt);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe('CONFIRMED');
  });

  it('keeps a still-held booking bookable when only an old payment session paid late', async () => {
    const { ticketId, payment } = await bookAndPay();
    // The session expired, the booking itself is still held.
    await prisma.payment.update({
      where: { id: payment.paymentId },
      data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
    });
    provider.nextState = providerState({ amount: payment.amount, status: 'SUCCEEDED', paidAt: new Date().toISOString() });

    await paymentService.reconcilePendingPayments();

    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } })).status).toBe('REQUIRES_REVIEW');
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe('BOOKED');
  });

  it('counts only payments whose status changed when re-polling the late window', async () => {
    const { payment } = await bookAndPay();
    await prisma.payment.update({
      where: { id: payment.paymentId },
      data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
    });
    provider.nextState = providerState({ amount: payment.amount, status: 'EXPIRED' });

    expect(await paymentService.reconcilePendingPayments()).toBe(0);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } })).status).toBe('EXPIRED');
  });

  it('does not record paidAt on a declined payment', async () => {
    const { payment } = await bookAndPay();
    provider.nextState = providerState({
      amount: payment.amount,
      status: 'FAILED',
      failureCode: 'pmo:81',
      paidAt: '2026-12-03T00:47:40.000Z',
    });

    await paymentService.reconcilePendingPayments();

    const updated = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(updated.status).toBe('FAILED');
    expect(updated.failureCode).toBe('pmo:81');
    expect(updated.paidAt).toBeNull();
  });

  it('requires the return token to read a payment status', async () => {
    const { payment } = await bookAndPay();
    await request(app).get(`/api/payments/${payment.paymentId}/status`).expect(404);
    await request(app).get(`/api/payments/${payment.paymentId}/status`).query({ token: 'wrong' }).expect(404);
  });
});

/**
 * The booking must outlive the bank's hosted page (10 min), otherwise a buyer who
 * presses «Оплатить» late in the hold could pay for seats that were already released.
 */
describe('booking hold while the bank page is open', () => {
  let provider: FakeSyncProvider;
  let holdApp: ReturnType<typeof createApp>['app'];
  const pageLifetime = () => provider.sessionLifetimeMs + PAYMENT_SESSION_MARGIN_MS;

  beforeEach(() => {
    provider = new FakeSyncProvider();
    const paymentService = new PaymentService({
      prisma,
      provider,
      publicAppUrl: process.env.PUBLIC_APP_URL!,
      webhookBaseUrl: process.env.PUBLIC_APP_URL!,
      bookingHoldMs: getBookingHoldMs(),
    });
    holdApp = createApp({ prisma, paymentService }).app;
  });

  it('starting a payment extends the hold past the bank page lifetime', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(holdApp, venueId, zoneId);
    const before = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });

    const startedAt = Date.now();
    const payment = await createPayment(holdApp, ticketId);

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
    expect(ticket.expiresAt!.getTime()).toBeGreaterThan(before.expiresAt!.getTime());
    expect(ticket.expiresAt!.getTime()).toBeGreaterThanOrEqual(startedAt + pageLifetime());
    expect(dbPayment.expiresAt!.getTime()).toBe(ticket.expiresAt!.getTime());
  });

  it('extends every ticket of a group', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const res = await request(holdApp)
      .post('/api/tickets/register')
      .send({ name: 'Group', phone: '+994501234567', email: 'g@example.com', venueId, items: [{ zoneId, quantity: 2 }] })
      .expect(201);
    const startedAt = Date.now();
    await createPayment(holdApp, res.body.data.id);

    const group = await prisma.ticket.findMany({ where: { groupId: res.body.data.groupId } });
    expect(group).toHaveLength(2);
    for (const t of group) expect(t.expiresAt!.getTime()).toBeGreaterThanOrEqual(startedAt + pageLifetime());
  });

  it('cannot hold seats forever: the hold never goes past booking + TTL + one page lifetime', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(holdApp, venueId, zoneId);
    // Booked 5 minutes ago and kept alive by earlier payment attempts.
    const bookedAt = new Date(Date.now() - 5 * 60_000);
    await prisma.ticket.update({
      where: { id: ticketId },
      data: { bookedAt, expiresAt: new Date(Date.now() + 60_000) },
    });

    await createPayment(holdApp, ticketId);

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.expiresAt!.getTime()).toBe(bookedAt.getTime() + getBookingHoldMs() + pageLifetime());
  });

  it('reusing the active payment does not extend the hold again', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(holdApp, venueId, zoneId);
    await createPayment(holdApp, ticketId);
    const first = (await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).expiresAt!.getTime();

    await createPayment(holdApp, ticketId);
    const second = (await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).expiresAt!.getTime();
    expect(second).toBe(first);
  });

  it('a failed bank call does not extend the hold', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(holdApp, venueId, zoneId);
    const before = (await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).expiresAt!.getTime();
    provider.createPayment = () => Promise.reject(new Error('bank down'));

    await request(holdApp).post('/api/payments').send({ ticketId }).expect(500);

    const after = (await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).expiresAt!.getTime();
    expect(after).toBe(before);
  });
});
