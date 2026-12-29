import { expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { upcomingVenueWhere, deactivatePastVenues } from './afisha';

it('uses the same exclusive visibility and inclusive deactivation boundary across midnight', async () => {
  const now = new Date('2026-12-24T00:30:00Z');
  const cutoff = new Date('2026-12-23T22:30:00Z');
  expect(upcomingVenueWhere(now)).toEqual({
    active: true, OR: [{ date: { gt: cutoff } }, { date: null, soon: true }],
  });
  const updateMany = vi.fn();
  await deactivatePastVenues({ venue: { updateMany } } as unknown as PrismaClient, now);
  expect(updateMany).toHaveBeenCalledWith({
    where: { active: true, date: { lte: cutoff } },
    data: { active: false },
  });
});
