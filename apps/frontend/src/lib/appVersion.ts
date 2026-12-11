import { useEffect, useState } from 'react';

declare const __BUILD_ID__: string;

/** Set at build time (vite.config.ts) and written to /version.json alongside the bundle. */
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';

const CHECK_INTERVAL_MS = 60 * 1000;

async function fetchDeployedBuildId(): Promise<string | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { build?: unknown };
    return typeof body.build === 'string' ? body.build : null;
  } catch {
    return null;
  }
}

/**
 * True once a newer build is deployed than the one this tab runs. A scanner left open
 * at the door (or installed as an app) would otherwise keep old code for hours.
 */
export function useNewVersionAvailable(): boolean {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (BUILD_ID === 'dev') return;
    let stopped = false;

    const check = async () => {
      const deployed = await fetchDeployedBuildId();
      if (!stopped && deployed && deployed !== BUILD_ID) setAvailable(true);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };

    void check();
    const timer = window.setInterval(() => void check(), CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return available;
}

/** Registers the scanner's service worker (installability and an offline notice). */
export function registerScannerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || BUILD_ID === 'dev') return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/scanner-sw.js', { scope: '/admin' }).catch(err => {
      console.warn('Scanner service worker registration failed', err);
    });
  });
}
