// The sales funnel as components see it: each step goes to Meta and, on the public pages,
// to Clarity. Every function is safe to call with analytics off or blocked.

import { clarityEvent, initClarity } from './clarity';
import { initMetaPixel, sendDetached, trackOnPage, type EventContent } from './metaPixel';

export { readMetaAttribution, type MetaAttribution } from './metaPixel';

const TICKET_PATH = '/ticket';

/** Public pages only. Never call it on the ticket or admin pages. */
export function initAnalytics(): void {
  initMetaPixel();
  initClarity();
}

const reported = new Set<string>();

/** True the first time a key is seen during this page load. */
function claim(key: string): boolean {
  if (reported.has(key)) return false;
  reported.add(key);
  return true;
}

/** True the first time a key is seen in this tab, page reloads included. */
function claimInTab(key: string): boolean {
  if (!claim(key)) return false;
  const storageKey = `tea-ticket-analytics:${key}`;
  try {
    if (sessionStorage.getItem(storageKey)) return false;
    sessionStorage.setItem(storageKey, '1');
  } catch {
    // Storage blocked: the in-memory guard remains.
  }
  return true;
}

/** Once per event per page load, however often the calling effect runs. */
export function trackViewContent(slug: string): void {
  if (!claim(`view:${slug}`)) return;
  trackOnPage('ViewContent', { slug });
  clarityEvent('ViewContent');
}

/** The first seat or ticket picked; later cart changes are not reported. */
export function trackAddToCart(slug: string): void {
  if (!claim(`cart:${slug}`)) return;
  trackOnPage('AddToCart', { slug });
  clarityEvent('AddToCart');
}

/** The booking is created. Sent right before the redirect to the ticket page. */
export function trackInitiateCheckout(content: EventContent): void {
  sendDetached('InitiateCheckout', content, `/e/${encodeURIComponent(content.slug)}`);
  clarityEvent('InitiateCheckout');
}

/** The buyer leaves for the bank page. */
export function trackAddPaymentInfo(paymentId: string, content: EventContent): void {
  if (!claimInTab(`payment-info:${paymentId}`)) return;
  sendDetached('AddPaymentInfo', content, TICKET_PATH);
}

/**
 * The bank confirmed the payment. The backend reports the same sale through the Conversions
 * API; the shared event id (the payment id) lets Meta count it once.
 */
export function trackPurchase(paymentId: string, content: EventContent): void {
  if (!claimInTab(`purchase:${paymentId}`)) return;
  sendDetached('Purchase', content, TICKET_PATH, paymentId);
}
