/**
 * Door-staff link credential. /admin?pass=<secret> stores the secret here and drops it
 * from the URL; the scanner then sends it as X-Checkin-Pass instead of an admin token.
 */
const PASS_KEY = 'scanner_pass';
const PASS_QUERY_PARAM = 'pass';
export const CHECKIN_PASS_HEADER = 'X-Checkin-Pass';

export function getStoredPass(): string | null {
  return localStorage.getItem(PASS_KEY);
}

export function clearStoredPass(): void {
  localStorage.removeItem(PASS_KEY);
}

/**
 * Takes ?pass= from the current URL (a freshly opened link wins over an older one)
 * and removes it from the address bar so it does not linger in history or screenshots.
 */
export function adoptPassFromUrl(): void {
  const url = new URL(window.location.href);
  const secret = url.searchParams.get(PASS_QUERY_PARAM)?.trim();
  if (!secret) return;
  localStorage.setItem(PASS_KEY, secret);
  url.searchParams.delete(PASS_QUERY_PARAM);
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

/** Accepts a pasted door-staff link (or the bare secret). Returns false if it is neither. */
export function storePassFromLink(input: string): boolean {
  const text = input.trim();
  if (!text) return false;
  let secret: string | null = null;
  try {
    secret = new URL(text).searchParams.get(PASS_QUERY_PARAM);
  } catch {
    // Not a URL: a bare secret is URL-safe base64 of 32 bytes (43 chars).
    secret = /^[A-Za-z0-9_-]{40,}$/.test(text) ? text : null;
  }
  if (!secret?.trim()) return false;
  localStorage.setItem(PASS_KEY, secret.trim());
  return true;
}

/** The link an admin hands to door staff. */
export function buildPassLink(secret: string): string {
  return `${window.location.origin}/admin?${PASS_QUERY_PARAM}=${encodeURIComponent(secret)}`;
}
