import { execSync } from 'child_process';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app';
import { PaymentService, getBookingHoldMs } from '../src/services/payments/payment-service';
import {
  createPayment,
  FakeSyncProvider,
  providerState,
  postMockWebhook,
  resetDatabase,
  seedAdminUser,
  seedSuperAdmin,
  seedSystemRoles,
  seedVenueWithZone,
} from './helpers';

const prisma = new PrismaClient();
let app: ReturnType<typeof createApp>['app'];
let adminToken: string;

beforeAll(() => {
  execSync('npx prisma migrate deploy', {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'pipe',
  });
  app = createApp({ prisma }).app;
});

beforeEach(async () => {
  await resetDatabase(prisma);
  adminToken = (await seedSuperAdmin(prisma)).token;
});

async function paidGroup(price = 10): Promise<{ ticketIds: string[]; paymentId: string; amount: string }> {
  const { venueId, zoneId } = await seedVenueWithZone(prisma);
  await prisma.zone.update({ where: { id: zoneId }, data: { price } });
  const registered = await request(app)
    .post('/api/tickets/register')
    .send({
      name: 'Buyer',
      phone: '+994501234567',
      email: 'buyer@example.com',
      venueId,
      items: [{ zoneId, quantity: 2 }],
    })
    .expect(201);

  const groupId = registered.body.data.groupId as string;
  const members = await prisma.ticket.findMany({
    where: { groupId },
    orderBy: { createdAt: 'asc' },
  });
  expect(members).toHaveLength(2);

  const payment = await createPayment(app, registered.body.data.id);
  const dbPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.paymentId } });
  await postMockWebhook(app, 'mock', {
    eventId: `evt_refund_${groupId}`,
    event: 'payment.succeeded',
    paymentId: dbPayment.providerPaymentId,
    orderId: payment.paymentId,
    amount: payment.amount,
    currency: 'AZN',
    status: 'SUCCEEDED',
    paidAt: new Date().toISOString(),
  }).expect(200);

  return {
    ticketIds: members.map(t => t.id),
    paymentId: payment.paymentId,
    amount: payment.amount,
  };
}

function refund(ticketId: string, ticketIds: string[], token = adminToken) {
  return request(app)
    .post(`/api/tickets/${ticketId}/refund`)
    .set('Authorization', `Bearer ${token}`)
    .send({ ticketIds });
}

describe('ticket refunds', () => {
  it('refunds one person in a group and leaves the other ticket valid', async () => {
    const { ticketIds, paymentId } = await paidGroup(10);

    const res = await refund(ticketIds[0], [ticketIds[0]]).expect(200);
    expect(res.body.data.partial).toBe(true);
    expect(res.body.data.amount).toBe('10.0000');

    const refunded = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[0] } });
    const kept = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[1] } });
    expect(refunded.status).toBe('REFUNDED');
    expect(kept.status).toBe('CONFIRMED');

    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment.status).toBe('SUCCEEDED');
    expect(payment.refundedAmount.toFixed(4)).toBe('10.0000');

    const rows = await prisma.paymentRefund.findMany({ where: { paymentId } });
    expect(rows).toHaveLength(1);
    expect(rows[0].partial).toBe(true);
    expect(rows[0].ticketIds).toEqual([ticketIds[0]]);
    expect(rows[0].pmoResultCode).toBe('2');
  });

  it('refunds the rest of the group up to the paid amount', async () => {
    const { ticketIds, paymentId, amount } = await paidGroup(10);

    await refund(ticketIds[0], [ticketIds[0]]).expect(200);
    const second = await refund(ticketIds[1], [ticketIds[1]]).expect(200);
    expect(second.body.data.partial).toBe(false);
    expect(second.body.data.amount).toBe('10.0000');

    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment.refundedAmount.toFixed(4)).toBe(amount);
    const statuses = await prisma.ticket.findMany({ where: { id: { in: ticketIds } } });
    expect(statuses.every(t => t.status === 'REFUNDED')).toBe(true);
  });

  it('does not refund a ticket that was already used for entry', async () => {
    const { ticketIds } = await paidGroup();
    await prisma.ticket.update({ where: { id: ticketIds[0] }, data: { checkedIn: true } });

    const res = await refund(ticketIds[0], [ticketIds[0]]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TICKET_ALREADY_CHECKED_IN');

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[0] } });
    expect(ticket.status).toBe('CONFIRMED');
  });

  it('refunds a ticket already used for entry once the admin confirms it explicitly', async () => {
    const { ticketIds } = await paidGroup();
    await prisma.ticket.update({ where: { id: ticketIds[0] }, data: { checkedIn: true } });

    await request(app)
      .post(`/api/tickets/${ticketIds[0]}/refund`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ticketIds: [ticketIds[0]], allowCheckedIn: true })
      .expect(200);

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[0] } });
    expect(ticket.status).toBe('REFUNDED');
    expect(ticket.checkedIn).toBe(true);
  });

  it('refuses a second refund of the same ticket', async () => {
    const { ticketIds } = await paidGroup();
    await refund(ticketIds[0], [ticketIds[0]]).expect(200);
    const again = await refund(ticketIds[0], [ticketIds[0]]);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('REFUND_NOT_ALLOWED');
  });

  it('refuses a refund when the ticket was confirmed without a card payment', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const registered = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, quantity: 1 }],
      })
      .expect(201);
    const ticketId = registered.body.data.id as string;
    await prisma.ticket.update({
      where: { id: ticketId },
      data: { status: 'CONFIRMED', confirmationSource: 'MANUAL' },
    });

    const res = await refund(ticketId, [ticketId]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REFUND_NOT_AVAILABLE');
  });

  it('hides the action from a manager', async () => {
    await seedSystemRoles(prisma);
    const manager = await seedAdminUser(prisma, {
      email: 'manager@test.local',
      password: 'manager-password',
      roleSlug: 'manager',
    });
    const { ticketIds } = await paidGroup();
    const res = await refund(ticketIds[0], [ticketIds[0]], manager.token);
    expect(res.status).toBe(403);
  });
});

describe('refunds against a webhook-less bank (two-phase)', () => {
  let provider: FakeSyncProvider;
  let paymentService: PaymentService;
  let bankApp: ReturnType<typeof createApp>['app'];

  beforeEach(() => {
    provider = new FakeSyncProvider();
    paymentService = new PaymentService({
      prisma,
      provider,
      publicAppUrl: process.env.PUBLIC_APP_URL!,
      webhookBaseUrl: process.env.PUBLIC_APP_URL!,
      bookingHoldMs: getBookingHoldMs(),
    });
    bankApp = createApp({ prisma, paymentService }).app;
  });

  async function paidBankGroup(price = 10) {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    await prisma.zone.update({ where: { id: zoneId }, data: { price } });
    const registered = await request(bankApp)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, quantity: 2 }],
      })
      .expect(201);
    const payment = await createPayment(bankApp, registered.body.data.id);
    provider.nextState = providerState({ amount: payment.amount, status: 'SUCCEEDED', paidAt: new Date().toISOString() });
    await paymentService.reconcilePendingPayments();

    const members = await prisma.ticket.findMany({
      where: { groupId: registered.body.data.groupId },
      orderBy: { createdAt: 'asc' },
    });
    expect(members.every(t => t.status === 'CONFIRMED')).toBe(true);
    return { ticketIds: members.map(t => t.id), paymentId: payment.paymentId, amount: payment.amount };
  }

  function bankRefund(ticketId: string, ticketIds: string[]) {
    return request(bankApp)
      .post(`/api/tickets/${ticketId}/refund`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ticketIds });
  }

  async function ageRefunds(paymentId: string, msAgo: number) {
    await prisma.paymentRefund.updateMany({
      where: { paymentId },
      data: { createdAt: new Date(Date.now() - msAgo) },
    });
  }

  it('releases the reserved amount when the bank declines, and allows a retry', async () => {
    const { ticketIds, paymentId } = await paidBankGroup();
    provider.refundOutcome = 'decline';

    const res = await bankRefund(ticketIds[0], [ticketIds[0]]);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('REFUND_FAILED');
    const failed = await prisma.paymentRefund.findFirstOrThrow({ where: { paymentId } });
    expect(failed.status).toBe('FAILED');
    expect(failed.failureReason).toMatch(/67/);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).refundedAmount.toFixed(4)).toBe('0.0000');
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[0] } })).status).toBe('CONFIRMED');

    provider.refundOutcome = 'approve';
    await bankRefund(ticketIds[0], [ticketIds[0]]).expect(200);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[0] } })).status).toBe('REFUNDED');
  });

  it('keeps a refund pending when the bank answer is lost, and never calls the bank twice', async () => {
    const { ticketIds, paymentId } = await paidBankGroup();
    provider.refundOutcome = 'lost-after-execution';

    const res = await bankRefund(ticketIds[0], [ticketIds[0]]);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('REFUND_PENDING');
    expect(res.body.error.message).not.toMatch(/отклонил/);

    const pending = await prisma.paymentRefund.findFirstOrThrow({ where: { paymentId } });
    expect(pending.status).toBe('PENDING');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).refundedAmount.toFixed(4)).toBe('10.0000');

    // Retrying — the same ticket or another one of the order — is blocked: the bank
    // may already have moved the money (here it did).
    provider.refundOutcome = 'approve';
    const retry = await bankRefund(ticketIds[0], [ticketIds[0]]);
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('REFUND_IN_PROGRESS');
    expect((await bankRefund(ticketIds[1], [ticketIds[1]])).status).toBe(409);
    expect(provider.refundCallCount).toBe(1);

    // Too fresh to settle: the bank call might still be in flight.
    expect(await paymentService.reconcilePendingRefunds()).toBe(0);

    await ageRefunds(paymentId, 2 * 60_000);
    expect(await paymentService.reconcilePendingRefunds()).toBe(1);

    const settled = await prisma.paymentRefund.findFirstOrThrow({ where: { paymentId } });
    expect(settled.status).toBe('SUCCEEDED');
    expect(settled.partial).toBe(true);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[0] } })).status).toBe('REFUNDED');
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[1] } })).status).toBe('CONFIRMED');
  });

  it('fails a pending refund the bank never executed, but only after a safe delay', async () => {
    const { ticketIds, paymentId } = await paidBankGroup();
    provider.refundOutcome = 'lost-before-execution';
    expect((await bankRefund(ticketIds[0], [ticketIds[0]])).body.error.code).toBe('REFUND_PENDING');

    await ageRefunds(paymentId, 2 * 60_000);
    expect(await paymentService.reconcilePendingRefunds()).toBe(0);
    expect((await prisma.paymentRefund.findFirstOrThrow({ where: { paymentId } })).status).toBe('PENDING');

    await ageRefunds(paymentId, 16 * 60_000);
    expect(await paymentService.reconcilePendingRefunds()).toBe(1);
    expect((await prisma.paymentRefund.findFirstOrThrow({ where: { paymentId } })).status).toBe('FAILED');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).refundedAmount.toFixed(4)).toBe('0.0000');
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketIds[0] } })).status).toBe('CONFIRMED');
  });

  it('serialises two parallel refunds of one order into a single bank call', async () => {
    const { ticketIds } = await paidBankGroup();
    const [a, b] = await Promise.all([
      bankRefund(ticketIds[0], [ticketIds[0]]),
      bankRefund(ticketIds[0], [ticketIds[0]]),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(provider.refundCallCount).toBe(1);
  });

  it('lists a late payment for the organiser and refunds it in full', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const registered = await request(bankApp)
      .post('/api/tickets/register')
      .send({ name: 'Late Payer', phone: '+994501234567', email: 'late@example.com', venueId, items: [{ zoneId, quantity: 1 }] })
      .expect(201);
    const payment = await createPayment(bankApp, registered.body.data.id);
    const past = new Date(Date.now() - 60_000);
    await prisma.ticket.update({ where: { id: registered.body.data.id }, data: { expiresAt: past } });
    await prisma.payment.update({ where: { id: payment.paymentId }, data: { expiresAt: past } });
    provider.nextState = providerState({ amount: payment.amount, status: 'SUCCEEDED', paidAt: new Date().toISOString() });
    await paymentService.reconcilePendingPayments();

    const issues = await request(bankApp)
      .get('/api/payments/issues')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(issues.body.data).toHaveLength(1);
    expect(issues.body.data[0]).toMatchObject({
      paymentId: payment.paymentId,
      status: 'REQUIRES_REVIEW',
      failureCode: 'HOLD_EXPIRED',
      buyer: { name: 'Late Payer', email: 'late@example.com' },
    });

    // The buyer's ticket page says the money arrived, not just "booking expired".
    const beforeRefund = await request(bankApp).get(`/api/tickets/${registered.body.data.id}`).expect(200);
    expect(beforeRefund.body.data.paymentReview).toEqual({ amount: payment.amount, refunded: false });

    // A ticket refund is refused (nothing was confirmed) — the payment refund is the path.
    expect((await bankRefund(registered.body.data.id, [registered.body.data.id])).status).toBe(409);

    const refunded = await request(bankApp)
      .post(`/api/payments/${payment.paymentId}/refund`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(refunded.body.data.amount).toBe(payment.amount);
    expect(provider.bankRefunded).toBe(payment.amount);

    const after = await request(bankApp)
      .get('/api/payments/issues')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(after.body.data).toHaveLength(0);
    const afterRefund = await request(bankApp).get(`/api/tickets/${registered.body.data.id}`).expect(200);
    expect(afterRefund.body.data.paymentReview).toEqual({ amount: payment.amount, refunded: true });

    // Refunding it again is refused without calling the bank.
    expect((await request(bankApp)
      .post(`/api/payments/${payment.paymentId}/refund`)
      .set('Authorization', `Bearer ${adminToken}`)).status).toBe(409);
    expect(provider.refundCallCount).toBe(1);
  });

  it('hides payment issues of other organisers\' events', async () => {
    await seedSystemRoles(prisma);
    const other = await seedAdminUser(prisma, { email: 'other@test.local', password: 'x', roleSlug: 'admin' });
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const registered = await request(bankApp)
      .post('/api/tickets/register')
      .send({ name: 'B', phone: '+994501234567', email: 'b@example.com', venueId, items: [{ zoneId, quantity: 1 }] })
      .expect(201);
    const payment = await createPayment(bankApp, registered.body.data.id);
    await prisma.payment.update({ where: { id: payment.paymentId }, data: { status: 'REQUIRES_REVIEW', failureCode: 'HOLD_EXPIRED' } });

    const res = await request(bankApp).get('/api/payments/issues').set('Authorization', `Bearer ${other.token}`).expect(200);
    expect(res.body.data).toHaveLength(0);
    const refundRes = await request(bankApp)
      .post(`/api/payments/${payment.paymentId}/refund`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(refundRes.status).toBe(403);
  });
});

describe('deleting paid tickets', () => {
  function del(ticketId: string) {
    return request(app).delete(`/api/tickets/${ticketId}`).set('Authorization', `Bearer ${adminToken}`);
  }

  it('refuses to delete a ticket whose card payment still holds the money', async () => {
    const { ticketIds } = await paidGroup(10);

    const res = await del(ticketIds[1]).expect(409);
    expect(res.body.error.code).toBe('TICKET_PAID');
    expect(await prisma.ticket.count({ where: { id: { in: ticketIds } } })).toBe(2);
  });

  it('allows deleting a refunded ticket but not its still-paid group mate', async () => {
    const { ticketIds } = await paidGroup(10);
    await refund(ticketIds[0], [ticketIds[0]]).expect(200);

    await del(ticketIds[0]).expect(200);
    const res = await del(ticketIds[1]).expect(409);
    expect(res.body.error.code).toBe('TICKET_PAID');
  });

  it('refuses while a payment is open on the bank page', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const registered = await request(app)
      .post('/api/tickets/register')
      .send({ name: 'Buyer', phone: '+994501234567', email: 'b@example.com', venueId, items: [{ zoneId, quantity: 1 }] })
      .expect(201);
    await createPayment(app, registered.body.data.id);

    const res = await del(registered.body.data.id).expect(409);
    expect(res.body.error.code).toBe('TICKET_PAID');
  });

  it('flags card-paid tickets in the admin list until they are refunded', async () => {
    const { ticketIds } = await paidGroup(10);
    await refund(ticketIds[0], [ticketIds[0]]).expect(200);

    const list = await request(app).get('/api/tickets').set('Authorization', `Bearer ${adminToken}`).expect(200);
    const flag = (id: string) => list.body.data.find((t: { id: string }) => t.id === id)?.cardMoneyHeld;
    expect(flag(ticketIds[0])).toBe(false);
    expect(flag(ticketIds[1])).toBe(true);
  });

  it('still deletes an unpaid booking', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const registered = await request(app)
      .post('/api/tickets/register')
      .send({ name: 'Buyer', phone: '+994501234567', email: 'b@example.com', venueId, items: [{ zoneId, quantity: 1 }] })
      .expect(201);

    await del(registered.body.data.id).expect(200);
  });
});
