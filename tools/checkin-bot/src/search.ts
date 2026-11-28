import type { PaymentRecord, Store } from './store';

export const SEARCH_LIMIT = 10;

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

/** Reads a single count such as "2". Returns null for anything that is not a whole number. */
export function parsePassedCount(text: string): number | null {
  const match = /^\s*(\d+)\s*$/.exec(text);
  return match ? Number(match[1]) : null;
}

export type MarkResult =
  | { ok: true; payment: PaymentRecord }
  | { ok: false; reason: 'not_found' | 'closed' | 'passed_out_of_range'; payment?: PaymentRecord };

/** Everyone in the group passed: the payment leaves the search for good. */
export function markAllPassed(store: Store, rrn: string, tgId: number): MarkResult {
  const current = store.getPayment(rrn);
  if (!current) return { ok: false, reason: 'not_found' };
  if (current.closed) return { ok: false, reason: 'closed', payment: current };
  return { ok: true, payment: store.recordAttendance(rrn, current.quantity, tgId) };
}

/**
 * Some of the group passed. The number is the running total, not an increment. The group
 * size comes from the statement, so the staff member only types how many came in.
 */
export function markPassedCount(store: Store, rrn: string, passed: number, tgId: number): MarkResult {
  const current = store.getPayment(rrn);
  if (!current) return { ok: false, reason: 'not_found' };
  if (current.closed) return { ok: false, reason: 'closed', payment: current };
  if (passed < 0 || passed > current.quantity) return { ok: false, reason: 'passed_out_of_range', payment: current };
  return { ok: true, payment: store.recordAttendance(rrn, passed, tgId) };
}

export const SEARCH_BUTTON = '🔍 Поиск';
export const STATS_BUTTON = '📊 Статистика';

export function formatStats(stats: {
  payments: number;
  closedPayments: number;
  tickets: number;
  passed: number;
  remaining: number;
}): string {
  const lines = [
    `Оплат в выписке: ${stats.payments} (закрыто полностью: ${stats.closedPayments})`,
    `Билетов всего: ${stats.tickets}`,
    `Прошло: ${stats.passed}`,
    `Осталось: ${stats.remaining}`,
  ];
  return lines.join('\n');
}
