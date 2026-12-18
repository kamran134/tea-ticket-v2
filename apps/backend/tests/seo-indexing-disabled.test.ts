import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

// Staging: this file runs with indexing off. The flag is read when the modules load,
// so it has to be set before the app is imported (vi.hoisted runs first).
vi.hoisted(() => {
  process.env.SEO_INDEXING_ENABLED = 'false';
});

const db = vi.hoisted(() => ({
  venue: { findFirst: vi.fn(), findMany: vi.fn() },
  zone: { findMany: vi.fn() },
  ticket: { groupBy: vi.fn() },
  zoneTable: { groupBy: vi.fn() },
  seat: { groupBy: vi.fn() },
}));

vi.mock('../src/db', () => ({ prisma: db }));

import { createApp } from '../src/app';
import { loadSeoIndexingEnabled } from '../src/services/seo/indexing';
import { renderSeoHead } from '../src/services/seo/render';

const ORIGIN = 'https://staging.birmanat.band';

describe('SEO_INDEXING_ENABLED', () => {
  it('accepts only the explicit values', () => {
    expect(loadSeoIndexingEnabled({ SEO_INDEXING_ENABLED: 'true' })).toBe(true);
    expect(loadSeoIndexingEnabled({ SEO_INDEXING_ENABLED: ' false ' })).toBe(false);
    expect(() => loadSeoIndexingEnabled({})).toThrow(/not set/);
    expect(() => loadSeoIndexingEnabled({ SEO_INDEXING_ENABLED: 'yes' })).toThrow(/"yes"/);
  });
});

describe('pages with indexing disabled', () => {
  it('marks every page noindex, nofollow', () => {
    const home = renderSeoHead({ kind: 'home', path: '/', events: [] }, ORIGIN, 'ru', false);
    expect(home).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(home).not.toContain('index, follow');
  });

  it('keeps Open Graph metadata for link previews', () => {
    const head = renderSeoHead({ kind: 'unavailable', path: '/' }, ORIGIN, 'ru', false);
    expect(head).toContain('<meta property="og:title"');
  });
});

describe('routes with indexing disabled', () => {
  let app: ReturnType<typeof createApp>['app'];

  beforeEach(() => {
    app = createApp({ prisma: db as never }).app;
    db.venue.findMany.mockResolvedValue([]);
  });

  it('answers the sitemap with 404', async () => {
    const res = await request(app).get('/api/seo/sitemap.xml').expect(404);
    expect(res.text).toBe('Not found');
    expect(db.venue.findMany).not.toHaveBeenCalled();
  });

  it('serves a noindex head fragment', async () => {
    const res = await request(app).get('/api/seo/head/').expect(200);
    expect(res.text).toContain('<meta name="robots" content="noindex, nofollow">');
  });

  it('sends X-Robots-Tag on every response, including the health check', async () => {
    const health = await request(app).get('/health').expect(200);
    expect(health.headers['x-robots-tag']).toBe('noindex, nofollow');
    const head = await request(app).get('/api/seo/head/').expect(200);
    expect(head.headers['x-robots-tag']).toBe('noindex, nofollow');
  });
});
