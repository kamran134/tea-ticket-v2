import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store';
import { markAllPassed, markPassedCount } from '../src/search';
import { formatStats } from '../src/format';

describe('door statistics', () => {
  it('counts tickets, passed and remaining across all payments', () => {
    const store = new Store(':memory:');
    store.upsertPayments([
      { rrn: '100000000001', amount: 40, quantity: 2, needsReview: false, paidAt: '2026-11-28 20:27:00', description: '' },
      { rrn: '100000000002', amount: 60, quantity: 3, needsReview: false, paidAt: '2026-11-28 20:41:00', description: '' },
      { rrn: '100000000003', amount: 20, quantity: 1, needsReview: false, paidAt: '2026-11-28 21:00:00', description: '' },
    ]);
    markPassedCount(store, '100000000001', 1, 42);
    markAllPassed(store, '100000000003', 42);

    const stats = store.stats();
    assert.equal(stats.payments, 3);
    assert.equal(stats.closedPayments, 1);
    assert.equal(stats.tickets, 6);
    assert.equal(stats.passed, 2);
    assert.equal(stats.remaining, 4);
    store.close();
  });

  it('returns zeros for an empty statement', () => {
    const store = new Store(':memory:');
    assert.deepEqual(store.stats(), { payments: 0, closedPayments: 0, tickets: 0, passed: 0, remaining: 0 });
    store.close();
  });

  it('formats the numbers for the chat', () => {
    const text = formatStats({ payments: 3, closedPayments: 1, tickets: 6, passed: 2, remaining: 4 });
    assert.ok(text.includes('Билетов всего: 6'));
    assert.ok(text.includes('Прошло: 2'));
    assert.ok(text.includes('Осталось: 4'));
  });
});

describe('reset of attendance', () => {
  it('reopens every group and keeps the check-in journal', () => {
    const store = new Store(':memory:');
    store.upsertPayments([
      { rrn: '200000000001', amount: 40, quantity: 2, needsReview: false, paidAt: '2026-11-28 20:27:00', description: '' },
      { rrn: '200000000002', amount: 60, quantity: 3, needsReview: false, paidAt: '2026-11-28 20:41:00', description: '' },
    ]);
    markAllPassed(store, '200000000001', 42);
    markPassedCount(store, '200000000002', 1, 42);

    assert.equal(store.resetAttendance(), 2);
    const stats = store.stats();
    assert.equal(stats.passed, 0);
    assert.equal(stats.closedPayments, 0);
    assert.equal(stats.remaining, 5);
    const journal = (store as unknown as { db: { prepare(sql: string): { get(): { n: number } } } })
      .db.prepare('SELECT COUNT(*) AS n FROM checkins').get().n;
    assert.equal(journal, 2);
    store.close();
  });
});
