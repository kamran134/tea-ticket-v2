import type { Prisma } from '@prisma/client';

/**
 * Events shown on the public Afisha: active ones that have not happened yet, plus
 * date-less SOON announcements. The single source of truth for "what is on sale now".
 */
export function upcomingVenueWhere(now: Date = new Date()): Prisma.VenueWhereInput {
  return { active: true, OR: [{ date: { gte: now } }, { soon: true }] };
}
