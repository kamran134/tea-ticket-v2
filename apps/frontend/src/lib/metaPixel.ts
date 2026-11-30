// Meta (Facebook) Pixel for a single advertised event. It is loaded on that event's page only
// and reports nothing but ViewContent. Configured in .env.production; off when unset.

const SCRIPT_URL = 'https://connect.facebook.net/en_US/fbevents.js';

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
  // No automatic PageView when the URL changes (language switch).
  fbq.disablePushState = true;
  window.fbq = fbq;
  window._fbq = fbq;

  const script = document.createElement('script');
  script.async = true;
  script.src = SCRIPT_URL;
  document.head.appendChild(script);
  return fbq;
}

/** Reports a view of the advertised event, once per page load. Never throws. */
export function trackTargetEventView(slug: string): void {
  try {
    const id = import.meta.env.VITE_META_PIXEL_ID?.trim() ?? '';
    const targetSlug = import.meta.env.VITE_META_PIXEL_EVENT_SLUG?.trim() ?? '';
    if (!/^\d+$/.test(id) || !targetSlug || slug !== targetSlug || window.fbq) return;

    const fbq = installFbq();
    // Must precede init: no automatic click and form-field collection.
    fbq('set', 'autoConfig', false, id);
    fbq('init', id);
    fbq('track', 'ViewContent', { content_type: 'product', content_ids: [slug] });
  } catch {
    // Analytics must never break the page.
  }
}
