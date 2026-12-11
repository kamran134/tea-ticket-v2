import { Router } from 'express';
import { prisma } from '../db';
import { upcomingVenueWhere } from '../services/afisha';

/**
 * Smart "buy tickets" link for partner sites: GET /buy redirects to the event page when
 * the Afisha has exactly one event (SOON announcements included), otherwise to the Afisha.
 * The query string (?lang=, utm_*) is carried over to the target.
 */
export const buyRouter = Router();

export function resolveBuyTarget(slugs: string[], search: string): string {
  const path = slugs.length === 1 ? `/e/${encodeURIComponent(slugs[0])}` : '/';
  return path + search;
}

buyRouter.get('/', async (req, res) => {
  const queryStart = req.originalUrl.indexOf('?');
  const search = queryStart === -1 ? '' : req.originalUrl.slice(queryStart);

  let slugs: string[] = [];
  try {
    // Two rows are enough to tell "exactly one" from "several".
    const venues = await prisma.venue.findMany({
      where: upcomingVenueWhere(),
      select: { slug: true },
      take: 2,
    });
    slugs = venues.map(v => v.slug);
  } catch (err) {
    // The button must never break: fall back to the Afisha.
    console.error('[buy] failed to load upcoming venues', err);
  }

  // The Afisha changes over time, so neither browsers nor Cloudflare may cache this.
  res.set('Cache-Control', 'no-store');
  res.redirect(302, resolveBuyTarget(slugs, search));
});
