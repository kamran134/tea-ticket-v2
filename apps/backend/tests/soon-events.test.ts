import { execSync } from 'child_process';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app';
import { resetRegisterRateLimit } from '../src/middleware/register-rate-limit';
import { resetDatabase, seedSuperAdmin } from './helpers';

const prisma = new PrismaClient();
let app: ReturnType<typeof createApp>['app'];

beforeAll(() => {
  execSync('npx prisma migrate deploy', { cwd: process.cwd(), env: process.env, stdio: 'pipe' });
  app = createApp({ prisma }).app;
});

beforeEach(async () => {
  await resetDatabase(prisma);
  resetRegisterRateLimit();
});

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe('SOON events', () => {
  it('creates an announced event without a date or place', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const res = await request(app)
      .post('/api/venues')
      .set(auth(token))
      .send({ name: 'Новый концерт', soon: true })
      .expect(201);
    expect(res.body.data.soon).toBe(true);
    expect(res.body.data.date).toBeNull();
    expect(res.body.data.slug).toMatch(/^novyy-kontsert-/);
  });

  it('still requires a date for a normal event', async () => {
    const { token } = await seedSuperAdmin(prisma);
    await request(app)
      .post('/api/venues')
      .set(auth(token))
      .send({ name: 'Без даты' })
      .expect(400);
  });

  it('lists SOON events in the public afisha after the dated ones', async () => {
    const { token } = await seedSuperAdmin(prisma);
    await request(app)
      .post('/api/venues')
      .set(auth(token))
      .send({ name: 'Скоро', soon: true })
      .expect(201);
    await request(app)
      .post('/api/venues')
      .set(auth(token))
      .send({ name: 'С датой', date: '2099-06-01T19:00:00.000Z' })
      .expect(201);

    const res = await request(app).get('/api/venues?upcoming=true').expect(200);
    expect(res.body.data.map((v: { name: string }) => v.name)).toEqual(['С датой', 'Скоро']);
  });

  it('lets an announced event take a date later', async () => {
    const { token } = await seedSuperAdmin(prisma);
    const created = await request(app)
      .post('/api/venues')
      .set(auth(token))
      .send({ name: 'Позже дата', soon: true })
      .expect(201);
    const id = created.body.data.id as string;

    const patched = await request(app)
      .patch(`/api/venues/${id}`)
      .set(auth(token))
      .send({ date: '2099-07-01T19:00:00.000Z', soon: false })
      .expect(200);
    expect(patched.body.data.date).toBe('2099-07-01T19:00:00.000Z');
    expect(patched.body.data.soon).toBe(false);
  });
});
