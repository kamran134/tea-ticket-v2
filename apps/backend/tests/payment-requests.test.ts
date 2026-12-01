import { execSync } from 'child_process';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app';
import { ErrorCodes } from '../src/errors';
import { resetRegisterRateLimit } from '../src/middleware/register-rate-limit';
import { resetDatabase, seedSuperAdmin } from './helpers';

const prisma = new PrismaClient();
let app: ReturnType<typeof createApp>['app'];

const FUTURE_DATE = '2099-06-01T19:00:00.000Z';
const LINKS = [
  'https://pay.example.test/1',
  'https://pay.example.test/2',
  'https://pay.example.test/3',
];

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
  resetRegisterRateLimit();
});

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function createConfiguredVenue(token: string, links = LINKS, price: number | null = 50) {
  const created = await request(app)
    .post('/api/venues')
    .set(auth(token))
    .send({ name: 'Чайная церемония', date: FUTURE_DATE })
    .expect(201);
  const id = created.body.data.id as string;
  const slug = created.body.data.slug as string;
  await request(app)
    .patch(`/api/venues/${id}`)
    .set(auth(token))
    .send({ paymentLinks: links, linkTicketPrice: price })
    .expect(200);
  return { id, slug };
}

describe('Venue payment links', () => {
  it('keeps links out of the public venue payload and exposes only the ticket limit', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { slug } = await createConfiguredVenue(token);

    const publicRes = await request(app).get(`/api/venues/by-slug/${slug}`).expect(200);
    expect(publicRes.body.data.paymentLinks).toBeUndefined();
    expect(publicRes.body.data.maxTickets).toBe(LINKS.length);

    const listRes = await request(app).get('/api/venues').expect(200);
    for (const venue of listRes.body.data) {
      expect(venue.paymentLinks).toBeUndefined();
    }

    const adminRes = await request(app)
      .get('/api/venues?all=true')
      .set(auth(token))
      .expect(200);
    expect(adminRes.body.data[0].paymentLinks).toEqual(LINKS);
  });

  it('drops blank trailing links but rejects a gap in the middle', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const created = await request(app)
      .post('/api/venues')
      .set(auth(token))
      .send({ name: 'Гэп', date: FUTURE_DATE })
      .expect(201);
    const id = created.body.data.id as string;

    await request(app)
      .patch(`/api/venues/${id}`)
      .set(auth(token))
      .send({ paymentLinks: [LINKS[0], '', LINKS[2]] })
      .expect(400);

    const ok = await request(app)
      .patch(`/api/venues/${id}`)
      .set(auth(token))
      .send({ paymentLinks: [LINKS[0], LINKS[1], '', ''] })
      .expect(200);
    expect(ok.body.data.paymentLinks).toEqual([LINKS[0], LINKS[1]]);
  });

  it('rejects links that are not http(s) URLs and more than ten links', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const created = await request(app)
      .post('/api/venues')
      .set(auth(token))
      .send({ name: 'Ссылки', date: FUTURE_DATE })
      .expect(201);
    const id = created.body.data.id as string;

    await request(app)
      .patch(`/api/venues/${id}`)
      .set(auth(token))
      .send({ paymentLinks: ['javascript:alert(1)'] })
      .expect(400);

    await request(app)
      .patch(`/api/venues/${id}`)
      .set(auth(token))
      .send({ paymentLinks: Array.from({ length: 11 }, (_, i) => `https://pay.example.test/${i}`) })
      .expect(400);
  });
});

describe('POST /api/payment-requests', () => {
  it('returns the link for exactly the requested number of tickets and stores the request', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token);

    const res = await request(app)
      .post('/api/payment-requests')
      .send({ venueId, quantity: 2 })
      .expect(201);

    expect(res.body.data.paymentUrl).toBe(LINKS[1]);
    expect(Number(res.body.data.amount)).toBe(100);

    const rows = await prisma.paymentRequest.findMany({ where: { venueId } });
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(2);
    expect(rows[0].name).toBeNull();
    expect(rows[0].phone).toBeNull();
  });

  it('does not store contacts sent by a cached older page', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token);

    await request(app)
      .post('/api/payment-requests')
      .send({ venueId, name: 'Анна', phone: '+994501234567', quantity: 1 })
      .expect(201);

    const row = await prisma.paymentRequest.findFirstOrThrow({ where: { venueId } });
    expect(row.name).toBeNull();
    expect(row.phone).toBeNull();
  });

  it('answers with amount zero when no ticket price is set', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token, LINKS, null);

    const res = await request(app)
      .post('/api/payment-requests')
      .send({ venueId, quantity: 1 })
      .expect(201);
    expect(Number(res.body.data.amount)).toBe(0);
  });

  it('refuses more tickets than there are links', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token);

    const res = await request(app)
      .post('/api/payment-requests')
      .send({ venueId, quantity: 4 })
      .expect(400);
    expect(res.body.error.code).toBe(ErrorCodes.INVALID_QUANTITY);
  });

  it('refuses a quantity outside 1..10 at validation', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token);

    for (const quantity of [0, 11, 1.5]) {
      await request(app)
        .post('/api/payment-requests')
        .send({ venueId, quantity })
        .expect(400);
    }
  });

  it('refuses venues without links', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token, []);

    const res = await request(app)
      .post('/api/payment-requests')
      .send({ venueId, quantity: 1 })
      .expect(409);
    expect(res.body.error.code).toBe(ErrorCodes.EVENT_NOT_AVAILABLE);
  });
});

describe('GET /api/payment-requests', () => {
  it('requires authentication', async () => {
    await request(app).get('/api/payment-requests?venueId=x').expect(401);
  });

  it('lists requests for the venue to an admin with tickets.view', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token);
    await request(app)
      .post('/api/payment-requests')
      .send({ venueId, quantity: 3 })
      .expect(201);

    const res = await request(app)
      .get(`/api/payment-requests?venueId=${venueId}`)
      .set(auth(token))
      .expect(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].quantity).toBe(3);
    expect(res.body.data[0].paymentUrl).toBeUndefined();
  });
});

describe('POST /api/payment-requests/:id/buyer-confirm', () => {
  it('records the buyer claim once and keeps the first timestamp on repeat', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token);
    const created = await request(app)
      .post('/api/payment-requests')
      .send({ venueId, quantity: 1 })
      .expect(201);
    const requestId = created.body.data.id as string;

    const first = await request(app)
      .post(`/api/payment-requests/${requestId}/buyer-confirm`)
      .expect(200);
    const firstAt = first.body.data.buyerConfirmedAt as string;
    expect(Number.isNaN(Date.parse(firstAt))).toBe(false);

    const second = await request(app)
      .post(`/api/payment-requests/${requestId}/buyer-confirm`)
      .expect(200);
    expect(second.body.data.buyerConfirmedAt).toBe(firstAt);

    const list = await request(app)
      .get(`/api/payment-requests?venueId=${venueId}`)
      .set(auth(token))
      .expect(200);
    expect(list.body.data[0].buyerConfirmedAt).toBe(firstAt);
  });

  it('answers 404 for an unknown request id', async () => {
    await request(app)
      .post('/api/payment-requests/does-not-exist/buyer-confirm')
      .expect(404);
  });
});

describe('POST /api/payment-requests/:id/link-open', () => {
  it('records the first time the buyer opened the link and keeps it on repeat', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const { id: venueId } = await createConfiguredVenue(token);
    const created = await request(app)
      .post('/api/payment-requests')
      .send({ venueId, quantity: 1 })
      .expect(201);
    const requestId = created.body.data.id as string;

    const first = await request(app).post(`/api/payment-requests/${requestId}/link-open`).expect(200);
    const firstAt = first.body.data.linkOpenedAt as string;
    expect(Number.isNaN(Date.parse(firstAt))).toBe(false);

    const second = await request(app).post(`/api/payment-requests/${requestId}/link-open`).expect(200);
    expect(second.body.data.linkOpenedAt).toBe(firstAt);

    const list = await request(app)
      .get(`/api/payment-requests?venueId=${venueId}`)
      .set(auth(token))
      .expect(200);
    expect(list.body.data[0].linkOpenedAt).toBe(firstAt);
    expect(list.body.data[0].buyerConfirmedAt).toBeNull();
  });

  it('answers 404 for an unknown request id', async () => {
    await request(app).post('/api/payment-requests/does-not-exist/link-open').expect(404);
  });
});
