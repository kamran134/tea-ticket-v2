// Meta (Facebook) Pixel. Off unless VITE_META_PIXEL_ID is set at build time.
//
// fbevents.js reports the full page URL, so it is loaded on the public shell only (main.tsx).
// The ticket page URL holds the ticket id and the payment return token: that page never loads
// the script and reports its events with single requests carrying a clean URL instead.
//
// Nothing here may throw: analytics must never break a purchase.

import { safely } from './safely';

const SCRIPT_URL = 'https://connect.facebook.net/en_US/fbevents.js';
const ENDPOINT = 'https://www.facebook.com/tr/';
// Prices are in manat, Meta gets dollars. The manat is pegged at 1.70 per dollar. Keep in step
// with AZN_PER_USD in the backend (services/meta/conversions.ts): both report the same sale.
const CURRENCY = 'USD';
const AZN_PER_USD = 1.7;

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: Fbq;
  loaded: boolean;
  version: string;
  disablePushState: boolean;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

export interface EventContent {
  slug: string;
  /** In manat, as shown to the buyer. */
  value?: number;
  quantity?: number;
}

/** First-party cookies set by fbevents.js; they tie a sale to the ad that led to it. */
export interface MetaAttribution {
  fbp?: string;
  fbc?: string;
}

function pixelId(): string | null {
  const id = import.meta.env.VITE_META_PIXEL_ID?.trim() ?? '';
  return /^\d+$/.test(id) ? id : null;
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
  // No automatic PageView when the URL changes: the language switch rewrites ?lang.
  fbq.disablePushState = true;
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

function aznToUsd(amount: number): number {
  return Math.round((amount / AZN_PER_USD) * 100) / 100;
}

function eventData({ slug, value, quantity }: EventContent): Record<string, unknown> {
  return {
    content_type: 'product',
    content_ids: [slug],
    ...(value !== undefined && Number.isFinite(value) && { value: aznToUsd(value), currency: CURRENCY }),
    ...(quantity !== undefined && { num_items: quantity }),
  };
}

/** For pages that loaded the pixel and stay open after the event. */
export function trackOnPage(event: 'ViewContent' | 'AddToCart', content: EventContent): void {
  safely(() => window.fbq?.('track', event, eventData(content)));
}

function readCookie(name: string): string | undefined {
  const prefix = `${name}=`;
  const pair = document.cookie.split('; ').find(c => c.startsWith(prefix));
  return pair?.slice(prefix.length) || undefined;
}

/** Undefined when the pixel is off or left no cookies (blocked, never loaded). */
export function readMetaAttribution(): MetaAttribution | undefined {
  try {
    if (!pixelId()) return undefined;
    const fbp = readCookie('_fbp');
    const fbc = readCookie('_fbc');
    return fbp || fbc ? { ...(fbp && { fbp }), ...(fbc && { fbc }) } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sends one event without fbevents.js. `keepalive` lets it outlive the page (a redirect often
 * follows), and the referrer is dropped because it would carry the real page URL.
 */
export function sendDetached(
  event: 'InitiateCheckout' | 'AddPaymentInfo' | 'Purchase',
  content: EventContent,
  path: string,
  eventId?: string,
): void {
  safely(() => {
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
    for (const [key, value] of Object.entries(readMetaAttribution() ?? {})) params.set(key, value);
    if (eventId) params.set('eid', eventId);

    void fetch(url.toString(), {
      mode: 'no-cors',
      credentials: 'include',
      keepalive: true,
      referrerPolicy: 'no-referrer',
    }).catch(() => undefined);
  });
}
