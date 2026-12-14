// Analytics consent. Visitors from the EEA, the UK and Switzerland are asked first; nothing
// is loaded or sent before they accept. Everyone else is covered by the privacy policy.
//
// The region is judged by the device time zone: no external lookup and no server round trip,
// at the price of missing a European whose clock is set elsewhere.

export type Consent = 'granted' | 'denied' | 'undecided';

const STORAGE_KEY = 'tea-ticket-analytics-consent';

/** European time zones outside the EEA, the UK and Switzerland. Any other one asks. */
const NO_CONSENT_EUROPE = new Set([
  'Europe/Moscow', 'Europe/Kaliningrad', 'Europe/Samara', 'Europe/Saratov', 'Europe/Volgograd',
  'Europe/Astrakhan', 'Europe/Ulyanovsk', 'Europe/Kirov', 'Europe/Simferopol',
  'Europe/Minsk', 'Europe/Kiev', 'Europe/Kyiv', 'Europe/Uzhgorod', 'Europe/Zaporozhye',
  'Europe/Chisinau', 'Europe/Tiraspol', 'Europe/Istanbul', 'Europe/Tirane',
]);

/** Parts of the EEA whose zones are not named Europe/*. */
const CONSENT_ELSEWHERE = new Set([
  'Atlantic/Canary', 'Atlantic/Madeira', 'Atlantic/Azores', 'Atlantic/Reykjavik', 'Iceland',
  'Arctic/Longyearbyen', 'Asia/Nicosia', 'Asia/Famagusta', 'Africa/Ceuta',
  'America/Guadeloupe', 'America/Martinique', 'America/Cayenne', 'America/Marigot',
  'Indian/Reunion', 'Indian/Mayotte', 'GB', 'Eire', 'Portugal', 'Poland',
]);

export function requiresConsent(timeZone: string | undefined): boolean {
  // Privacy browsers hide the zone behind UTC: ask, rather than assume.
  if (!timeZone || /^(Etc\/)?(UTC|GMT|UCT|Zulu|Universal|Greenwich)$/i.test(timeZone)) return true;
  if (timeZone.startsWith('Europe/')) return !NO_CONSENT_EUROPE.has(timeZone);
  return CONSENT_ELSEWHERE.has(timeZone);
}

function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

let required: boolean | undefined;

export function isConsentRequired(): boolean {
  return (required ??= requiresConsent(deviceTimeZone()));
}

// Remembers the answer for this page when storage is blocked.
let answered: Consent = 'undecided';

export function getConsent(): Consent {
  if (!isConsentRequired()) return 'granted';
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'granted' || stored === 'denied') return stored;
  } catch {
    // Storage blocked: fall through to the in-memory answer.
  }
  return answered;
}

export function storeConsent(consent: 'granted' | 'denied'): void {
  answered = consent;
  try {
    localStorage.setItem(STORAGE_KEY, consent);
  } catch {
    // Asked again on the next page.
  }
}

/** Cookies of Meta Pixel and Clarity, set on this host or any parent domain. */
export function deleteAnalyticsCookies(): void {
  const labels = window.location.hostname.split('.');
  const domains = labels.map((_, i) => `; domain=.${labels.slice(i).join('.')}`);
  for (const name of ['_fbp', '_fbc', '_clck', '_clsk']) {
    for (const domain of ['', ...domains]) {
      document.cookie = `${name}=; path=/; max-age=0${domain}`;
    }
  }
}
