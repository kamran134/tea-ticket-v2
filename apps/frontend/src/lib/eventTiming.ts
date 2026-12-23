import type { Venue } from '../types';

type EventTiming = 'active' | 'upcoming' | 'past';

/** The event date is also used as the cutoff on the public event page. */
export function eventTiming(venue: Pick<Venue, 'date' | 'active'>, now = Date.now()): EventTiming {
  const time = venue.date ? new Date(venue.date).getTime() : NaN;
  if (Number.isFinite(time) && time < now) return 'past';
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
