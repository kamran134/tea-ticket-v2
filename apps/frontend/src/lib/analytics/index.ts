// The sales funnel as components see it: each step goes to Meta and, on the public pages,
// to Clarity. Every function is safe to call with analytics off or blocked,
// and does nothing without consent where it is required (consent.ts).

import { clarityEvent, initClarity, isClarityConfigured } from './clarity';
import { deleteAnalyticsCookies, getConsent, isConsentRequired, storeConsent } from './consent';
import {
  initMetaPixel,
  isPixelConfigured,
  readAdCookies,
  sendDetached,
  trackOnPage,
  type EventContent,
  type MetaAttribution,
} from './metaPixel';
import { safely } from './safely';

export type { MetaAttribution } from './metaPixel';

const TICKET_PATH = '/ticket';

/** True on pages that may load the scripts, i.e. that called initAnalytics(). */
let scriptsAllowed = false;
/** Steps made before the visitor answered; reported on acceptance, dropped on refusal. */
let beforeAnswer: Array<() => void> = [];

function loadScripts(): void {
  initMetaPixel();
  initClarity({ consentGiven: isConsentRequired() });
}

/** Public pages only. Never call it on the ticket or admin pages. */
export function initAnalytics(): void {
  scriptsAllowed = true;
  if (getConsent() === 'granted') loadScripts();
}

function whenConsented(step: () => void): void {
  const consent = getConsent();
  if (consent === 'granted') step();
  else if (consent === 'undecided') beforeAnswer.push(step);
}

/** Nothing to ask about while no analytics tool is configured. */
function isConfigured(): boolean {
  return isPixelConfigured() || isClarityConfigured();
}

/** The banner opens by itself only where the scripts would load: not over a ticket's QR code. */
export function needsConsentAnswer(): boolean {
  return scriptsAllowed && isConfigured() && getConsent() === 'undecided';
}

/** Whether to offer changing the answer (footer link). */
export function hasConsentSettings(): boolean {
  return isConfigured() && isConsentRequired();
}

export function answerConsent(consent: 'granted' | 'denied'): void {
  const before = getConsent();
  storeConsent(consent);
  const steps = beforeAnswer;
  beforeAnswer = [];

  if (consent === 'granted') {
    if (!scriptsAllowed) return;
    loadScripts();
    for (const step of steps) step();
    return;
  }
  safely(deleteAnalyticsCookies);
  // Loaded scripts cannot be unloaded and would set the cookies again.
  if (before === 'granted' && scriptsAllowed) window.location.reload();
}

const settingsListeners = new Set<() => void>();

export function openConsentSettings(): void {
  for (const listener of settingsListeners) listener();
}

export function onConsentSettingsOpen(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

/**
 * Passed to the backend with a payment, which then reports the sale to Meta too. Undefined
 * tells it not to; an empty object means allowed, but the browser holds no ad cookies.
 */
export function readMetaAttribution(): MetaAttribution | undefined {
  return isPixelConfigured() && getConsent() === 'granted' ? readAdCookies() : undefined;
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
  whenConsented(() => {
    trackOnPage('ViewContent', { slug });
    clarityEvent('ViewContent');
  });
}

/** The first seat or ticket picked; later cart changes are not reported. */
export function trackAddToCart(slug: string): void {
  if (!claim(`cart:${slug}`)) return;
  whenConsented(() => {
    trackOnPage('AddToCart', { slug });
    clarityEvent('AddToCart');
  });
}

/** The booking is created. Sent right before the redirect to the ticket page. */
export function trackInitiateCheckout(content: EventContent): void {
  if (getConsent() !== 'granted') return;
  sendDetached('InitiateCheckout', content, `/e/${encodeURIComponent(content.slug)}`);
  clarityEvent('InitiateCheckout');
}

/** The buyer leaves for the bank page. */
export function trackAddPaymentInfo(paymentId: string, content: EventContent): void {
  if (getConsent() !== 'granted' || !claimInTab(`payment-info:${paymentId}`)) return;
  sendDetached('AddPaymentInfo', content, TICKET_PATH);
}

/**
 * The bank confirmed the payment. The backend reports the same sale through the Conversions
 * API; the shared event id (the payment id) lets Meta count it once.
 */
export function trackPurchase(paymentId: string, content: EventContent): void {
  if (getConsent() !== 'granted' || !claimInTab(`purchase:${paymentId}`)) return;
  sendDetached('Purchase', content, TICKET_PATH, paymentId);
}
