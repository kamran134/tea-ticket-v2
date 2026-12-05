/** Shown for SOON events that have no poster of their own yet. Served from public/. */
export const SOON_POSTER_SRC = '/soon-poster.jpg';

/** The poster to show: the event's own image, or the default one for SOON events. */
export function effectivePosterSrc(venue: { posterImage: string | null; soon: boolean }): string | null {
  return venue.posterImage ?? (venue.soon ? SOON_POSTER_SRC : null);
}
