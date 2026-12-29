import { createHash, randomBytes } from 'crypto';
import { EVENT_DURATION_MS } from './afisha';
import { prisma } from '../db';

/** Baku has no DST since 2016, so the event day boundary is a fixed UTC+4. */
const BAKU_OFFSET_MS = 4 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Writing lastUsedAt on every scan is pointless; once a minute is enough to show activity. */
const LAST_USED_THROTTLE_MS = 60 * 1000;

export interface ValidCheckinPass {
  id: string;
  venueId: string;
  label: string | null;
  expiresAt: Date;
}

/** A fresh link secret: 256 random bits, URL-safe. Only its hash is ever stored. */
export function createPassSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function hashPassSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/**
 * Two hours after the start. An announced event without a date
 * yet ends with the current day, so a link handed out for it still burns tonight.
 */
export function passExpiry(eventDate: Date | null, now: Date = new Date()): Date {
  if (eventDate) return new Date(eventDate.getTime() + EVENT_DURATION_MS);
  const reference = now;
  const bakuDayStart = Math.floor((reference.getTime() + BAKU_OFFSET_MS) / DAY_MS) * DAY_MS;
  return new Date(bakuDayStart + DAY_MS - BAKU_OFFSET_MS);
}

/** Resolves a link secret to a pass that may still be used, or null. */
export async function findValidPass(secret: string, now: Date = new Date()): Promise<ValidCheckinPass | null> {
  if (!secret) return null;
  const pass = await prisma.checkinPass.findUnique({
    where: { tokenHash: hashPassSecret(secret) },
    select: { venue: { select: { date: true, cancelled: true } }, id: true, venueId: true, label: true, expiresAt: true, revokedAt: true, lastUsedAt: true },
  });
  if (!pass || pass.revokedAt || pass.venue.cancelled || (pass.venue.date && passExpiry(pass.venue.date) <= now) || pass.expiresAt <= now) return null;

  if (!pass.lastUsedAt || now.getTime() - pass.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS) {
    await prisma.checkinPass
      .update({ where: { id: pass.id }, data: { lastUsedAt: now } })
      .catch(err => console.error('[checkin-pass] failed to touch lastUsedAt', err));
  }
  return { id: pass.id, venueId: pass.venueId, label: pass.label, expiresAt: pass.expiresAt };
}
