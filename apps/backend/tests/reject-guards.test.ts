import { execSync } from 'child_process';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app';
import { registerTicket, resetDatabase, seedSuperAdmin, seedVenueWithZone } from './helpers';

const prisma = new PrismaClient();
let app: ReturnType<typeof createApp>['app'];
let adminToken: string;

beforeAll(async () => {
  execSync('npx prisma migrate deploy', { cwd: process.cwd(), env: process.env, stdio: 'pipe' });
  process.env.ADMIN_PASSWORD_HASH = 'unused-in-tests';
  app = createApp({ prisma }).app;
});

beforeEach(async () => {
  await resetDatabase(prisma);
  adminToken = (await seedSuperAdmin(prisma)).token;
});

function setStatus(ticketId: string, status: string) {
  return request(app)
    .patch(`/api/tickets/${ticketId}/status`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ status });
}

async function confirmedTicket(): Promise<string> {
  const { venueId, zoneId } = await seedVenueWithZone(prisma);
  const { ticketId } = await registerTicket(app, venueId, zoneId);
  await setStatus(ticketId, 'CONFIRMED').expect(200);
  return ticketId;
}

describe('Rejecting a confirmed ticket', () => {
  it('still works for a manually confirmed ticket nobody has used', async () => {
    const ticketId = await confirmedTicket();
    const res = await setStatus(ticketId, 'REJECTED').expect(200);
    expect(res.body.data.status).toBe('REJECTED');
  });

  it('is refused once the guest has been checked in', async () => {
    const ticketId = await confirmedTicket();
    await prisma.ticket.update({ where: { id: ticketId }, data: { checkedIn: true, checkedInAt: new Date() } });

    const res = await setStatus(ticketId, 'REJECTED').expect(409);
    expect(res.body.error.code).toBe('TICKET_ALREADY_CHECKED_IN');
  });

  it('is refused while card money is held — the money must be refunded instead', async () => {
    const ticketId = await confirmedTicket();
    await prisma.payment.create({
      data: {
        checkoutId: ticketId,
        provider: 'mock',
        idempotencyKey: `test-${ticketId}`,
        amount: 25,
        status: 'SUCCEEDED',
        paidAt: new Date(),
      },
    });

    const res = await setStatus(ticketId, 'REJECTED').expect(409);
    expect(res.body.error.code).toBe('TICKET_PAID');
  });

  it('can confirm again after a rejection without a duplicate confirmation email', async () => {
    const ticketId = await confirmedTicket();
    await setStatus(ticketId, 'REJECTED').expect(200);
    await setStatus(ticketId, 'CONFIRMED').expect(200);
    expect(await prisma.emailJob.count({ where: { checkoutId: ticketId } })).toBe(1);
  });
});
