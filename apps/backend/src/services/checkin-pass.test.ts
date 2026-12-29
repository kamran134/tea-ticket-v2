import { describe, expect, it } from 'vitest';
import { createPassSecret, hashPassSecret, passExpiry } from './checkin-pass';

describe('passExpiry', () => {
  it('ends two hours after start', () => {
    // 18:00 in Baku (UTC+4) on 11 January.
    expect(passExpiry(new Date('2027-01-11T14:00:00Z')).toISOString()).toBe('2027-01-11T16:00:00.000Z');
  });

  it('crosses UTC midnight correctly when needed', () => {
    // 01:30 on 12 January in Baku is still 11 January in UTC.
    expect(passExpiry(new Date('2027-01-11T21:30:00Z')).toISOString()).toBe('2027-01-11T23:30:00.000Z');
  });

  it('burns tonight for an announced event without a date', () => {
    const now = new Date('2027-03-05T09:00:00Z'); // 13:00 in Baku
    expect(passExpiry(null, now).toISOString()).toBe('2027-03-05T20:00:00.000Z');
  });
});

describe('pass secrets', () => {
  it('are URL-safe, unique and stored only as a stable hash', () => {
    const a = createPassSecret();
    const b = createPassSecret();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(hashPassSecret(a)).toBe(hashPassSecret(a));
    expect(hashPassSecret(a)).not.toBe(a);
  });
});
