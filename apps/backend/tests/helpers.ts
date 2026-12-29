import { createHmac } from 'crypto';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import type { Express } from 'express';
import { signAdminToken } from '../src/middleware/auth';
import { SYSTEM_ROLES } from '../src/services/permissions';
import type { PaymentProvider } from '../src/services/payments/payment-provider';
import { RefundDeclinedError } from '../src/services/payments/types';
import type {
  CreatePaymentInput,
  CreatePaymentResult,
  ProviderPaymentState,
  RefundPaymentResult,
} from '../src/services/payments/types';
import { sumAmounts } from '../src/services/payments/decimal';

/**
 * How FakeSyncProvider answers a refund:
 * - approve: the bank executes it and says so;
 * - decline: the bank definitely refuses (business error);
 * - lost-after-execution: the bank executes it, but the answer never arrives;
 * - lost-before-execution: the call dies before the bank does anything.
 */
export type FakeRefundOutcome = 'approve' | 'decline' | 'lost-after-execution' | 'lost-before-execution';

export const TEST_WEBHOOK_SECRET = process.env.MOCK_WEBHOOK_SECRET ?? 'test-mock-webhook-secret';

/**
 * Stand-in for a webhook-less provider (Kapital TXPG in production) — status is only
 * ever available via getPaymentStatus(), same as the real thing. Lets tests exercise
 * payment-service.ts's sync/reconcile/amount-guard logic through the real HTTP stack
 * without a network call to the actual bank sandbox.
 */
export class FakeSyncProvider implements PaymentProvider {
  readonly name = 'kapital-fake';
  readonly supportsWebhooks = false;
  readonly sessionLifetimeMs = 10 * 60_000;

  /** Set by the test before a call that should trigger a status sync. */
  nextState: ProviderPaymentState | null = null;
  /** Incremented on every getPaymentStatus() call — used to assert throttling. */
  statusCallCount = 0;
  refundOutcome: FakeRefundOutcome = 'approve';
  refundCallCount = 0;
  /** What the bank has actually returned, reported as ProviderPaymentState.refundedAmount. */
  bankRefunded = '0.0000';

  private counter = 0;

  createPayment(_input: CreatePaymentInput): Promise<CreatePaymentResult> {
    this.counter += 1;
    return Promise.resolve({
      providerPaymentId: `fake_${this.counter}`,
      redirectUrl: `https://fake-bank.test/pay/${this.counter}`,
      status: 'CREATED',
    });
  }

  getPaymentStatus(providerPaymentId: string): Promise<ProviderPaymentState> {
    this.statusCallCount += 1;
    if (!this.nextState) {
      throw new Error('FakeSyncProvider.nextState was not set by the test');
    }
    return Promise.resolve({
      ...this.nextState,
      refundedAmount: this.nextState.refundedAmount ?? this.bankRefunded,
      providerPaymentId,
    });
  }

  refundPayment(_providerPaymentId: string, amount: string): Promise<RefundPaymentResult> {
    this.refundCallCount += 1;
    switch (this.refundOutcome) {
      case 'decline':
        return Promise.reject(new RefundDeclinedError('Kapital declined the refund: 67 Invalid amount', '67'));
      case 'lost-after-execution':
        this.bankRefunded = sumAmounts([this.bankRefunded, amount]);
        return Promise.reject(new Error('The operation was aborted due to timeout'));
      case 'lost-before-execution':
        return Promise.reject(new Error('fetch failed'));
      default:
        this.bankRefunded = sumAmounts([this.bankRefunded, amount]);
        return Promise.resolve({ approvalCode: '963348', pmoResultCode: '1' });
    }
  }
}

/** A provider state for FakeSyncProvider.nextState; override what the test needs. */
export function providerState(overrides: Partial<ProviderPaymentState> & { amount: string }): ProviderPaymentState {
  return {
    providerPaymentId: '',
    orderId: '',
    currency: 'AZN',
    status: 'CREATED',
    paidAt: null,
    failureCode: null,
    refundedAmount: null,
    ...overrides,
  };
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.guestLink.deleteMany();
  await prisma.contactTemplate.deleteMany();
  await prisma.adminAuditLog.deleteMany();
  await prisma.adminUser.deleteMany();
  await prisma.adminRole.deleteMany();
  await prisma.emailWebhookEvent.deleteMany();
  await prisma.inboundEmail.deleteMany();
  await prisma.emailJob.deleteMany();
  await prisma.paymentWebhookEvent.deleteMany();
  await prisma.paymentDiagnostic.deleteMany();
  await prisma.paymentRefund.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.ticket.deleteMany();
  await prisma.promoCode.deleteMany();
  await prisma.seat.deleteMany();
  await prisma.zoneTable.deleteMany();
  await prisma.zone.deleteMany();
  await prisma.venue.deleteMany();
  await prisma.gridTemplate.deleteMany();
}

export const TEST_ADMIN_EMAIL = 'owner@test.local';
export const TEST_ADMIN_PASSWORD = 'test-admin-password';

/** Fast hash — tests do not need production cost. */
const TEST_BCRYPT_COST = 4;

export async function seedSystemRoles(prisma: PrismaClient): Promise<void> {
  for (const role of SYSTEM_ROLES) {
    await prisma.adminRole.upsert({
      where: { slug: role.slug },
      create: {
        slug: role.slug,
        name: role.name,
        description: role.description,
        permissions: [...role.permissions],
        isSystem: true,
        isSuperAdmin: role.isSuperAdmin,
      },
      update: {},
    });
  }
}

export async function seedAdminUser(
  prisma: PrismaClient,
  opts: { email: string; password: string; roleSlug: string; name?: string },
): Promise<{ id: string; token: string; roleId: string }> {
  const role = await prisma.adminRole.findUniqueOrThrow({ where: { slug: opts.roleSlug } });
  const user = await prisma.adminUser.create({
    data: {
      email: opts.email.toLowerCase(),
      name: opts.name ?? opts.email,
      passwordHash: await bcrypt.hash(opts.password, TEST_BCRYPT_COST),
      roleId: role.id,
    },
  });
  return { id: user.id, roleId: role.id, token: signAdminToken(user.id, user.tokenVersion) };
}

export async function seedSuperAdmin(prisma: PrismaClient): Promise<{ id: string; token: string }> {
  await seedSystemRoles(prisma);
  return seedAdminUser(prisma, {
    email: TEST_ADMIN_EMAIL,
    password: TEST_ADMIN_PASSWORD,
    roleSlug: 'super-admin',
    name: 'Owner',
  });
}

/**
 * An event date safely in the future. Fixtures used a fixed date that has since
 * passed, after which registration answered 409 and half the suite failed.
 */
export function futureEventDate(daysAhead = 60): Date {
  return new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
}

export async function seedVenueWithZone(prisma: PrismaClient): Promise<{
  venueId: string;
  zoneId: string;
}> {
  const venue = await prisma.venue.create({
    data: {
      name: 'Test Venue',
      slug: `test-${Date.now()}`,
      date: futureEventDate(),
      active: true,
    },
  });
  const zone = await prisma.zone.create({
    data: {
      venueId: venue.id,
      name: 'General',
      price: 25,
      capacity: 100,
      type: 'GENERAL',
    },
  });
  return { venueId: venue.id, zoneId: zone.id };
}

export async function registerTicket(
  app: Express,
  venueId: string,
  zoneId: string,
  price = 25,
): Promise<{ ticketId: string; expiresAt: string }> {
  if (price !== 25) {
    // price comes from zone; caller should create zone with desired price
  }
  const res = await request(app)
    .post('/api/tickets/register')
    .send({
      name: 'Test Buyer',
      phone: '+994501234567',
      email: 'buyer@example.com',
      venueId,
      items: [{ zoneId, quantity: 1 }],
    })
    .expect(201);

  return {
    ticketId: res.body.data.id,
    expiresAt: res.body.data.expiresAt,
  };
}

export function signMockWebhook(body: string, secret = TEST_WEBHOOK_SECRET): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

export function postMockWebhook(
  app: Express,
  provider: string,
  payload: Record<string, unknown>,
  secret = TEST_WEBHOOK_SECRET,
) {
  const body = JSON.stringify(payload);
  const signature = signMockWebhook(body, secret);
  return request(app)
    .post(`/api/webhooks/payments/${provider}`)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Payment-Signature', signature)
    .send(body);
}

export async function createPayment(
  app: Express,
  ticketId: string,
): Promise<{
  paymentId: string;
  redirectUrl: string;
  returnToken: string;
  amount: string;
}> {
  const res = await request(app)
    .post('/api/payments')
    .send({ ticketId })
    .expect(201);

  return res.body.data;
}
