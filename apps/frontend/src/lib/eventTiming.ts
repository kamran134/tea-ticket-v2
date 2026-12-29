import type { Venue } from '../types';

type EventTiming = 'active' | 'upcoming' | 'draft' | 'past';

export const EVENT_VISIBILITY_MS = 2 * 60 * 60 * 1000;
export function eventTiming(venue: Pick<Venue, 'date' | 'active' | 'cancelled' | 'draft'>, now = Date.now()): EventTiming {
  if (venue.cancelled) return 'past';
  if (venue.draft && !venue.active) return 'draft';
  const time = venue.date ? new Date(venue.date).getTime() : NaN;
  if (Number.isFinite(time) && time + EVENT_VISIBILITY_MS <= now) return 'past';
  return venue.active ? 'active' : 'upcoming';
}

/** Prefer the next dated event, falling back to the most recent past event. */
export function nearestVenueId(venues: Pick<Venue, 'id' | 'date'>[], now = Date.now()): string {
  let best: { id: string; time: number } | null = null;
  let latestPast: { id: string; time: number } | null = null;
  for (const venue of venues) {
    if (!venue.date) continue;
    const time = new Date(venue.date).getTime();
    if (time >= now && (!best || time < best.time)) best = { id: venue.id, time };
    if (time < now && (!latestPast || time > latestPast.time)) latestPast = { id: venue.id, time };
  }
  return best?.id ?? latestPast?.id ?? '';
}
