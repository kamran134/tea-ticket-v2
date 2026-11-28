import type { PaymentRecord, Store } from './store';

export const SEARCH_LIMIT = 10;

/** The search accepts any run of digits from anywhere in the RRN. Returns null if there are none. */
export function digitsOnly(text: string): string | null {
  const digits = text.replace(/\D/g, '');
  return digits.length > 0 ? digits : null;
}

export function findOpenPayments(store: Store, text: string): PaymentRecord[] {
  const digits = digitsOnly(text);
  if (!digits) return [];
  return store.searchOpen(digits, SEARCH_LIMIT);
}

/**
 * Reads a time typed as four digits (hours then minutes: "2041" → 20:41). "20:41" also works.
 * Returns null for anything else.
 */
export function parseTimeQuery(text: string): string | null {
  const match = /^\s*(\d{2}):?(\d{2})\s*$/.exec(text);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${match[1]}:${match[2]}`;
}

/** Open payments made at the given HH:MM. Matches any date, so the minute alone narrows it. */
export function findOpenByTime(store: Store, hhmm: string): PaymentRecord[] {
  return store.listOpen().filter(p => extractHhmm(p.paidAt) === hhmm).slice(0, SEARCH_LIMIT);
}

/** Pulls HH:MM out of a statement timestamp such as "2026-11-28 20:41:21". */
export function extractHhmm(paidAt: string | null): string | null {
  if (!paidAt) return null;
  const match = /(\d{1,2}):(\d{2})/.exec(paidAt);
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

/** Reads "3 из 4" (also "3/4"). Returns null when the text has another shape. */
export function parsePassedOutOf(text: string): { passed: number; total: number } | null {
  const match = /^\s*(\d+)\s*(?:из|\/)\s*(\d+)\s*$/iu.exec(text);
  if (!match) return null;
  return { passed: Number(match[1]), total: Number(match[2]) };
}

export type MarkResult =
  | { ok: true; payment: PaymentRecord }
  | { ok: false; reason: 'not_found' | 'closed' | 'total_mismatch' | 'passed_out_of_range'; payment?: PaymentRecord };

/** Everyone in the group passed: the payment leaves the search for good. */
export function markAllPassed(store: Store, rrn: string, tgId: number): MarkResult {
  const current = store.getPayment(rrn);
  if (!current) return { ok: false, reason: 'not_found' };
  if (current.closed) return { ok: false, reason: 'closed', payment: current };
  return { ok: true, payment: store.recordAttendance(rrn, current.quantity, tgId) };
}

/**
 * Some of the group passed. The number is the running total, not an increment. The total
 * must match the group size from the statement, so a typo cannot silently change the group.
 */
export function markPassedOutOf(
  store: Store,
  rrn: string,
  passed: number,
  total: number,
  tgId: number,
): MarkResult {
  const current = store.getPayment(rrn);
  if (!current) return { ok: false, reason: 'not_found' };
  if (current.closed) return { ok: false, reason: 'closed', payment: current };
  if (total !== current.quantity) return { ok: false, reason: 'total_mismatch', payment: current };
  if (passed < 0 || passed > current.quantity) return { ok: false, reason: 'passed_out_of_range', payment: current };
  return { ok: true, payment: store.recordAttendance(rrn, passed, tgId) };
}
