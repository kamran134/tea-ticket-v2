import { PrismaClient } from '@prisma/client';
import { ACTIVE_PAYMENT_STATUSES } from './payments/types';
import { getBookingTtlSeconds } from './ttl';

/** Переводит просроченные BOOKED-брони в EXPIRED. Место снова продаётся,
 *  потому что unique по seatId действует только на BOOKED/PENDING/CONFIRMED. */
export async function expireStaleBookings(prisma: PrismaClient): Promise<number> {
  const result = await prisma.ticket.updateMany({
    where: {
      status: 'BOOKED',
      expiresAt: { lte: new Date() },
    },
    data: { status: 'EXPIRED' },
  });
  return result.count;
}

/** Переводит просроченные платёжные сессии в EXPIRED. */
export async function expireStalePayments(prisma: PrismaClient): Promise<number> {
  const now = new Date();
  const stale = await prisma.payment.findMany({
    where: {
      status: { in: [...ACTIVE_PAYMENT_STATUSES] },
      expiresAt: { lte: now },
    },
    select: { id: true },
  });

  if (stale.length === 0) {
    return 0;
  }

  const result = await prisma.payment.updateMany({
    where: { id: { in: stale.map(p => p.id) } },
    data: { status: 'EXPIRED' },
  });
  return result.count;
}

/** Holds shorter than this exist only in tests; they need a finer expiry tick. */
const SHORT_HOLD_SECONDS = 120;

/**
 * Every minute in production. Each run also polls the bank for payments whose hold
 * is due, so a 5-second tick is reserved for test setups with very short holds.
 */
export function getExpiryCronExpression(): string {
  return getBookingTtlSeconds() < SHORT_HOLD_SECONDS ? '*/5 * * * * *' : '0 * * * * *';
}
