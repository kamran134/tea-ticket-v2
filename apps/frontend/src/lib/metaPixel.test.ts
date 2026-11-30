import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PAGE = 'https://tickets.example/ticket?id=secret-ticket&paymentId=pay-1&returnToken=secret-token';

// Only the browser globals the module touches are stubbed.
describe('metaPixel', () => {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<undefined>>(async () => undefined);
  const appendChild = vi.fn();
  let storage: Map<string, string>;

  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockClear();
    appendChild.mockClear();
    storage = new Map();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', { location: { href: PAGE, origin: 'https://tickets.example' } });
    vi.stubGlobal('document', {
      cookie: 'other=1; _fbp=fb.1.1.2; _fbc=fb.1.1.click',
      referrer: PAGE,
      head: { appendChild },
      createElement: () => ({}),
    });
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    vi.stubEnv('VITE_META_PIXEL_ID', '123456789');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const load = () => import('./metaPixel');
  const sale = { slug: 'concert', value: 50, quantity: 2 };

  it.each(['', 'not-a-number'])('does nothing with the id %j', async id => {
    vi.stubEnv('VITE_META_PIXEL_ID', id);
    const pixel = await load();
    pixel.initMetaPixel();
    pixel.trackViewContent(sale);
    pixel.trackInitiateCheckout(sale);
    pixel.trackPurchase('pay-1', sale);
    expect(appendChild).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('turns automatic collection off before init and reports a view once', async () => {
    const pixel = await load();
    pixel.initMetaPixel();
    pixel.initMetaPixel();
    pixel.trackViewContent(sale);
    pixel.trackViewContent(sale);
    expect(appendChild).toHaveBeenCalledTimes(1);
    expect(window.fbq?.queue.map(args => args.slice(0, 2))).toEqual([
      ['set', 'autoConfig'],
      ['init', '123456789'],
      ['track', 'PageView'],
      ['track', 'ViewContent'],
    ]);
  });

  it('reports a purchase without the ticket id, token or referrer', async () => {
    const pixel = await load();
    pixel.trackPurchase('pay-1', sale);
    const [url, init] = fetchMock.mock.calls[0];
    const params = new URL(url).searchParams;
    expect(url).not.toContain('secret');
    expect(params.get('dl')).toBe('https://tickets.example/ticket');
    expect(params.get('ev')).toBe('Purchase');
    expect(params.get('cd[value]')).toBe('50');
    expect(params.get('cd[currency]')).toBe('AZN');
    expect(params.get('cd[content_ids]')).toBe('["concert"]');
    expect(params.get('eid')).toBe('pay-1');
    expect(params.get('fbp')).toBe('fb.1.1.2');
    expect(params.get('fbc')).toBe('fb.1.1.click');
    expect(init?.referrerPolicy).toBe('no-referrer');
    expect(appendChild).not.toHaveBeenCalled();
  });

  it('reports each payment once, also after a reload', async () => {
    (await load()).trackPurchase('pay-1', sale);
    vi.resetModules();
    const reloaded = await load();
    reloaded.trackPurchase('pay-1', sale);
    reloaded.trackPurchase('pay-2', sale);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never throws into the purchase flow', async () => {
    vi.stubGlobal('fetch', () => { throw new Error('blocked'); });
    const pixel = await load();
    expect(() => pixel.trackInitiateCheckout(sale)).not.toThrow();
  });
});
