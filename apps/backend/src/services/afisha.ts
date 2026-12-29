import type { Prisma, PrismaClient } from '@prisma/client';

export const EVENT_DURATION_MS = 2 * 60 * 60 * 1000;

export function eventCutoff(now = new Date()): Date {
  return new Date(now.getTime() - EVENT_DURATION_MS);
}

// The default public list also includes undated venues without a SOON announcement.
export function upcomingVenueWhere(now = new Date(), includeUndated = false): Prisma.VenueWhereInput {
  return {
    active: true,
    OR: [{ date: { gt: eventCutoff(now) } }, includeUndated ? { date: null } : { date: null, soon: true }],
  };
}

export function deactivatePastVenues(prisma: PrismaClient, now = new Date()) {
  return prisma.venue.updateMany({
    where: { active: true, date: { lte: eventCutoff(now) } },
    data: { active: false },
  });
}
