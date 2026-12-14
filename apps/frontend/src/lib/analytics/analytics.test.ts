import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PAGE = 'https://tickets.example/ticket?id=secret-ticket&paymentId=pay-1&returnToken=secret-token';

// Only the browser globals the modules touch are stubbed.
describe('analytics', () => {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<undefined>>(async () => undefined);
  const appendChild = vi.fn<(script: { src?: string }) => void>();
  let storage: Map<string, string>;
  let local: Map<string, string>;

  const setTimeZone = (timeZone: string) =>
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);

  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockClear();
    appendChild.mockClear();
    storage = new Map();
    local = new Map();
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
    setTimeZone('Asia/Baku');
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => local.set(key, value),
    });
    vi.stubEnv('VITE_META_PIXEL_ID', '123456789');
    vi.stubEnv('VITE_CLARITY_PROJECT_ID', 'abc123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const load = () => import('./index');
  const sale = { slug: 'concert', value: 50, quantity: 2 };

  it.each(['', 'not/an id'])('does nothing with the ids %j', async id => {
    vi.stubEnv('VITE_META_PIXEL_ID', id);
    vi.stubEnv('VITE_CLARITY_PROJECT_ID', id);
    const analytics = await load();
    analytics.initAnalytics();
    analytics.trackViewContent('concert');
    analytics.trackAddToCart('concert');
    analytics.trackInitiateCheckout(sale);
    analytics.trackAddPaymentInfo('pay-1', sale);
    analytics.trackPurchase('pay-1', sale);
    expect(analytics.readMetaAttribution()).toBeUndefined();
    expect(appendChild).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads both scripts once, without automatic collection, and reports each step once', async () => {
    const analytics = await load();
    analytics.initAnalytics();
    analytics.initAnalytics();
    for (let i = 0; i < 2; i++) {
      analytics.trackViewContent('concert');
      analytics.trackAddToCart('concert');
    }
    expect(appendChild.mock.calls.map(([script]) => script.src)).toEqual([
      'https://connect.facebook.net/en_US/fbevents.js',
      'https://www.clarity.ms/tag/abc123',
    ]);
    expect(window.fbq?.disablePushState).toBe(true);
    expect(window.fbq?.queue.map(args => args.slice(0, 2))).toEqual([
      ['set', 'autoConfig'],
      ['init', '123456789'],
      ['track', 'PageView'],
      ['track', 'ViewContent'],
      ['track', 'AddToCart'],
    ]);
    expect(window.clarity?.q).toEqual([['event', 'ViewContent'], ['event', 'AddToCart']]);
  });

  it('reports ticket page events without the ticket id, token or referrer', async () => {
    const analytics = await load();
    analytics.trackAddPaymentInfo('pay-1', sale);
    analytics.trackPurchase('pay-1', sale);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).not.toContain('secret');
      expect(new URL(url).searchParams.get('dl')).toBe('https://tickets.example/ticket');
      expect(init?.referrerPolicy).toBe('no-referrer');
      expect(init?.keepalive).toBe(true);
    }
    const params = new URL(fetchMock.mock.calls[1][0]).searchParams;
    expect(params.get('ev')).toBe('Purchase');
    expect(params.get('cd[value]')).toBe('29.41');
    expect(params.get('cd[currency]')).toBe('USD');
    expect(params.get('cd[content_ids]')).toBe('["concert"]');
    expect(params.get('cd[num_items]')).toBe('2');
    expect(params.get('eid')).toBe('pay-1');
    expect(params.get('fbp')).toBe('fb.1.1.2');
    expect(params.get('fbc')).toBe('fb.1.1.click');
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

  it('passes the ad cookies on for the server-side event', async () => {
    const analytics = await load();
    expect(analytics.readMetaAttribution()).toEqual({ fbp: 'fb.1.1.2', fbc: 'fb.1.1.click' });
    vi.stubGlobal('document', { cookie: 'other=1' });
    expect(analytics.readMetaAttribution()).toEqual({});
  });

  it('never throws into the purchase flow', async () => {
    vi.stubGlobal('fetch', () => { throw new Error('blocked'); });
    vi.stubGlobal('sessionStorage', undefined);
    const analytics = await load();
    expect(() => {
      analytics.trackInitiateCheckout(sale);
      analytics.trackPurchase('pay-1', sale);
    }).not.toThrow();
  });

  describe('in Europe', () => {
    const reload = vi.fn();

    beforeEach(() => {
      reload.mockClear();
      setTimeZone('Europe/Berlin');
      vi.stubGlobal('window', {
        location: { href: PAGE, origin: 'https://tickets.example', hostname: 'tickets.example', reload },
      });
    });

    it('loads and sends nothing before the visitor accepts', async () => {
      const analytics = await load();
      analytics.initAnalytics();
      analytics.trackViewContent('concert');
      analytics.trackInitiateCheckout(sale);
      analytics.trackAddPaymentInfo('pay-1', sale);
      analytics.trackPurchase('pay-1', sale);
      expect(analytics.needsConsentAnswer()).toBe(true);
      expect(analytics.readMetaAttribution()).toBeUndefined();
      expect(appendChild).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reports earlier steps on acceptance and remembers the answer', async () => {
      const analytics = await load();
      analytics.initAnalytics();
      analytics.trackViewContent('concert');
      analytics.answerConsent('granted');
      expect(appendChild).toHaveBeenCalledTimes(2);
      expect(window.fbq?.queue.map(args => args[1])).toContain('ViewContent');
      expect(window.clarity?.q?.[0][0]).toBe('consentv2');

      vi.resetModules();
      const nextPage = await load();
      nextPage.initAnalytics();
      expect(nextPage.needsConsentAnswer()).toBe(false);
      nextPage.trackPurchase('pay-1', sale);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('stays off after a refusal, also on the next page', async () => {
      const analytics = await load();
      analytics.initAnalytics();
      analytics.trackViewContent('concert');
      analytics.answerConsent('denied');
      vi.resetModules();
      const nextPage = await load();
      nextPage.initAnalytics();
      nextPage.trackPurchase('pay-1', sale);
      expect(nextPage.needsConsentAnswer()).toBe(false);
      expect(nextPage.hasConsentSettings()).toBe(true);
      expect(nextPage.readMetaAttribution()).toBeUndefined();
      expect(appendChild).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    });

    it('reloads the page when consent is withdrawn, to stop running scripts', async () => {
      const analytics = await load();
      analytics.initAnalytics();
      analytics.answerConsent('granted');
      analytics.answerConsent('denied');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('never opens the banner or loads scripts on the ticket page', async () => {
      const analytics = await load();
      expect(analytics.needsConsentAnswer()).toBe(false);
      analytics.answerConsent('granted');
      expect(appendChild).not.toHaveBeenCalled();
    });

    it('does not ask when no analytics tool is configured', async () => {
      vi.stubEnv('VITE_META_PIXEL_ID', '');
      vi.stubEnv('VITE_CLARITY_PROJECT_ID', '');
      const analytics = await load();
      analytics.initAnalytics();
      expect(analytics.needsConsentAnswer()).toBe(false);
      expect(analytics.hasConsentSettings()).toBe(false);
    });
  });

  it.each([
    ['Asia/Baku', false], ['Europe/Moscow', false], ['Europe/Istanbul', false], ['America/New_York', false],
    ['Europe/Berlin', true], ['Europe/London', true], ['Europe/Zurich', true], ['Asia/Nicosia', true],
    ['Atlantic/Canary', true], ['UTC', true], [undefined, true],
  ])('asks in %s: %s', async (timeZone, expected) => {
    const { requiresConsent } = await import('./consent');
    expect(requiresConsent(timeZone)).toBe(expected);
  });
});
