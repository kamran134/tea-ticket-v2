import { prisma } from '../db';
import { AppError, ErrorCodes } from '../errors';
import { can, type Actor } from './permissions';

/**
 * Two access levels to an event:
 *  - write: Super Admin, or the admin who created it;
 *  - read:  everyone with write access, plus roles granted `events.viewall`.
 * A null createdById (legacy row with no owner) is writable by Super Admin only.
 */
export function canAccessVenue(actor: Actor, createdById: string | null): boolean {
  return actor.isSuperAdmin || createdById === actor.id;
}

export function canReadVenue(actor: Actor, createdById: string | null): boolean {
  return can(actor, 'events.viewall') || canAccessVenue(actor, createdById);
}

export function assertVenueAccess(actor: Actor, createdById: string | null): void {
  if (canAccessVenue(actor, createdById)) return;
  throw new AppError(ErrorCodes.FORBIDDEN, 'You do not have access to this event', 403);
}

/** Narrows admin list queries to the actor's own events. Empty for Super Admin. */
export function venueOwnerWhere(actor: Actor): { createdById: string } | Record<string, never> {
  if (actor.isSuperAdmin) return {};
  return { createdById: actor.id };
}

/** Narrows admin read-only list queries. Empty when the actor may read every event. */
export function venueReadWhere(actor: Actor): { createdById: string } | Record<string, never> {
  if (can(actor, 'events.viewall')) return {};
  return venueOwnerWhere(actor);
}

async function loadVenue(
  venueId: string,
  actor: Actor,
  allowed: (actor: Actor, createdById: string | null) => boolean,
): Promise<{ id: string; createdById: string | null }> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { id: true, createdById: true },
  });
  if (!venue) {
    throw new AppError(ErrorCodes.EVENT_NOT_FOUND, 'Venue not found', 404);
  }
  if (!allowed(actor, venue.createdById)) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'You do not have access to this event', 403);
  }
  return venue;
}

/** Loads a venue the actor may change. */
export function loadOwnedVenue(venueId: string, actor: Actor) {
  return loadVenue(venueId, actor, canAccessVenue);
}

/** Loads a venue the actor may only need to look at. */
export function loadReadableVenue(venueId: string, actor: Actor) {
  return loadVenue(venueId, actor, canReadVenue);
}
