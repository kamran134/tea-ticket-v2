import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPaymentRequestRateLimit,
  PAYMENT_REQUEST_RATE_MAX,
  PAYMENT_REQUEST_RATE_WINDOW_MS,
} from '../src/middleware/payment-request-rate-limit';
import { ErrorCodes } from '../src/errors';

function testApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.post('/', createPaymentRequestRateLimit(), (_req, res) => res.status(201).json({ success: true }));
  return app;
}

const hit = (app: express.Express, ip: string) => request(app).post('/').set('X-Forwarded-For', ip);

describe('payment request rate limit', () => {
  beforeEach(() => {
    process.env.TEST_MODE = 'false';
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.TEST_MODE = 'true';
  });

  it('uses a five minute window', () => {
    expect(PAYMENT_REQUEST_RATE_WINDOW_MS).toBe(300_000);
  });

  it('blocks a flood from one IP, leaves others alone, and opens again after the window', async () => {
    const app = testApp();
    for (let i = 0; i < PAYMENT_REQUEST_RATE_MAX; i++) await hit(app, '203.0.113.40').expect(201);

    const blocked = await hit(app, '203.0.113.40').expect(429);
    expect(blocked.body.error.code).toBe(ErrorCodes.RATE_LIMITED);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(300);
    await hit(app, '203.0.113.41').expect(201);

    vi.advanceTimersByTime(PAYMENT_REQUEST_RATE_WINDOW_MS + 1000);
    await hit(app, '203.0.113.40').expect(201);
  });
});
