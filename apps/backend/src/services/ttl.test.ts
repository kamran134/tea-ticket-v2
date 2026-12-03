import { afterEach, describe, expect, it } from 'vitest';
import { getBookingTtlSeconds } from './ttl';

describe('TTL config', () => {
  const keys = ['BOOKING_TTL_SECONDS', 'PAYMENT_HOLD_SECONDS', 'PAYMENT_HOLD_MINUTES'];
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('holds a booking for 10 minutes by default', () => {
    for (const key of keys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    expect(getBookingTtlSeconds()).toBe(600);
  });

  it('BOOKING_TTL_SECONDS wins over the legacy PAYMENT_HOLD_* knobs', () => {
    for (const key of keys) saved[key] = process.env[key];
    process.env.BOOKING_TTL_SECONDS = '30';
    process.env.PAYMENT_HOLD_MINUTES = '15';
    expect(getBookingTtlSeconds()).toBe(30);
    delete process.env.BOOKING_TTL_SECONDS;
    expect(getBookingTtlSeconds()).toBe(900);
  });
});
