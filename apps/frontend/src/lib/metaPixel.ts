// Meta (Facebook) Pixel. Off unless VITE_META_PIXEL_ID is set at build time.
//
// fbevents.js reports the full page URL, so it is loaded on the public shell only (main.tsx).
// The ticket page URL holds the ticket id and the payment return token: that page never loads
// the script and reports Purchase with a single request carrying a clean URL instead.
//
// Nothing here may throw: analytics must never break a purchase.

const SCRIPT_URL = 'https://connect.facebook.net/en_US/fbevents.js';
const ENDPOINT = 'https://www.facebook.com/tr/';
const CURRENCY = 'AZN';

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: Fbq;
  loaded: boolean;
  version: string;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

export interface PixelEventContent {
  slug: string;
  value?: number;
  quantity?: number;
}

function pixelId(): string | null {
  const id = import.meta.env.VITE_META_PIXEL_ID?.trim() ?? '';
  return /^\d+$/.test(id) ? id : null;
}

function safely(action: () => void): void {
  try {
    action();
  } catch {
    // Blocked script, storage or network: the page goes on without analytics.
  }
}

/** Official bootstrap: calls are queued until fbevents.js takes over. */
function installFbq(): Fbq {
  const fbq = ((...args: unknown[]) => {
    if (fbq.callMethod) fbq.callMethod(...args);
    else fbq.queue.push(args);
  }) as Fbq;
  fbq.queue = [];
  fbq.push = fbq;
  fbq.loaded = true;
  fbq.version = '2.0';
  window.fbq = fbq;
  window._fbq = fbq;

  const script = document.createElement('script');
  script.async = true;
  script.src = SCRIPT_URL;
  document.head.appendChild(script);
  return fbq;
}

export function initMetaPixel(): void {
  safely(() => {
    const id = pixelId();
    if (!id || window.fbq) return;
    const fbq = installFbq();
    // Must precede init: no automatic click and form-field collection.
    fbq('set', 'autoConfig', false, id);
    fbq('init', id);
    fbq('track', 'PageView');
  });
}

function eventData({ slug, value, quantity }: PixelEventContent): Record<string, unknown> {
  return {
    content_type: 'product',
    content_ids: [slug],
    ...(value !== undefined && Number.isFinite(value) && { value, currency: CURRENCY }),
    ...(quantity !== undefined && { num_items: quantity }),
  };
}

let lastViewedSlug: string | null = null;

/** Once per event per page load, however often the calling effect runs. */
export function trackViewContent(content: PixelEventContent): void {
  safely(() => {
    if (!window.fbq || lastViewedSlug === content.slug) return;
    lastViewedSlug = content.slug;
    window.fbq('track', 'ViewContent', eventData(content));
  });
}

function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  const pair = document.cookie.split('; ').find(c => c.startsWith(prefix));
  return pair ? pair.slice(prefix.length) : null;
}

/**
 * Sends one event without fbevents.js. `keepalive` lets it outlive the page, and the referrer
 * is dropped because it would carry the real page URL.
 */
function sendEvent(event: string, content: PixelEventContent, path: string, eventId?: string): void {
  const id = pixelId();
  if (!id) return;

  const url = new URL(ENDPOINT);
  const params = url.searchParams;
  params.set('id', id);
  params.set('ev', event);
  params.set('dl', window.location.origin + path);
  params.set('ts', String(Date.now()));
  for (const [key, value] of Object.entries(eventData(content))) {
    params.set(`cd[${key}]`, Array.isArray(value) ? JSON.stringify(value) : String(value));
  }
  for (const cookie of ['fbp', 'fbc']) {
    // First-party cookies set by fbevents.js on the public pages; they tie the sale to the ad.
    const value = readCookie(`_${cookie}`);
    if (value) params.set(cookie, value);
  }
  if (eventId) params.set('eid', eventId);

  void fetch(url.toString(), {
    mode: 'no-cors',
    credentials: 'include',
    keepalive: true,
    referrerPolicy: 'no-referrer',
  }).catch(() => undefined);
}

/** Sent right before the redirect to the ticket page, hence not through fbq. */
export function trackInitiateCheckout(content: PixelEventContent): void {
  safely(() => sendEvent('InitiateCheckout', content, `/e/${encodeURIComponent(content.slug)}`));
}

const reportedPayments = new Set<string>();

/** At most once per payment: across overlapping polls (memory) and reloads (sessionStorage). */
function claimPayment(paymentId: string): boolean {
  if (reportedPayments.has(paymentId)) return false;
  reportedPayments.add(paymentId);
  const key = `tea-ticket-pixel-purchase:${paymentId}`;
  try {
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, '1');
  } catch {
    // Storage blocked: the in-memory guard remains.
  }
  return true;
}

export function trackPurchase(paymentId: string, content: PixelEventContent): void {
  safely(() => {
    if (!pixelId() || !claimPayment(paymentId)) return;
    sendEvent('Purchase', content, '/ticket', paymentId);
  });
}
