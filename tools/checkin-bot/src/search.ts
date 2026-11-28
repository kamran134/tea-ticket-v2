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
