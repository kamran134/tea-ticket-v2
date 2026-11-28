import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store';
import {
  digitsOnly,
  extractHhmm,
  findOpenByTime,
  findOpenPayments,
  markAllPassed,
  markPassedOutOf,
  parsePassedOutOf,
  parseTimeQuery,
} from '../src/search';

const TG_ID = 42;

let store: Store;

beforeEach(() => {
  store = new Store(':memory:');
  store.upsertPayments([
    { rrn: '123456789012', amount: 80, quantity: 4, needsReview: false, paidAt: '2026-12-04', description: '' },
    { rrn: '555444333222', amount: 20, quantity: 1, needsReview: false, paidAt: '2026-12-05', description: '' },
    { rrn: '999000111222', amount: 60, quantity: 3, needsReview: false, paidAt: '2026-12-05', description: '' },
  ]);
});

describe('search', () => {
  it('matches digits from anywhere in the RRN', () => {
    assert.equal(digitsOnly(' 3456 '), '3456');
    assert.deepEqual(findOpenPayments(store, '789').map(p => p.rrn), ['123456789012']);
    assert.deepEqual(findOpenPayments(store, '222').map(p => p.rrn).sort(), ['555444333222', '999000111222']);
    assert.deepEqual(findOpenPayments(store, 'abc'), []);
  });

  it('removes a payment from search once everyone has passed', () => {
    markAllPassed(store, '555444333222', TG_ID);
    assert.deepEqual(findOpenPayments(store, '555').map(p => p.rrn), []);
  });

  it('keeps a partly attended payment in search', () => {
    markPassedOutOf(store, '123456789012', 2, 4, TG_ID);
    const [found] = findOpenPayments(store, '123');
    assert.equal(found.attended, 2);
    assert.equal(found.closed, false);
  });
});

describe('check-in marks', () => {
  it('sets the running total, not an increment', () => {
    markPassedOutOf(store, '123456789012', 2, 4, TG_ID);
    const result = markPassedOutOf(store, '123456789012', 3, 4, TG_ID);
    assert.equal(result.ok && result.payment.attended, 3);
  });

  it('closes the payment when the total reaches the group size', () => {
    const result = markPassedOutOf(store, '123456789012', 4, 4, TG_ID);
    assert.equal(result.ok && result.payment.closed, true);
  });

  it('refuses a group size that does not match the statement', () => {
    const result = markPassedOutOf(store, '123456789012', 2, 5, TG_ID);
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, 'total_mismatch');
  });

  it('refuses a count outside the group', () => {
    const result = markPassedOutOf(store, '123456789012', 5, 4, TG_ID);
    assert.equal(!result.ok && result.reason, 'passed_out_of_range');
  });

  it('refuses to change a closed payment', () => {
    markAllPassed(store, '123456789012', TG_ID);
    const result = markPassedOutOf(store, '123456789012', 1, 4, TG_ID);
    assert.equal(!result.ok && result.reason, 'closed');
  });

  it('keeps attendance when the same statement is uploaded again', () => {
    markPassedOutOf(store, '123456789012', 2, 4, TG_ID);
    store.upsertPayments([
      { rrn: '123456789012', amount: 80, quantity: 4, needsReview: false, paidAt: '2026-12-04', description: 'снова' },
    ]);
    const payment = store.getPayment('123456789012');
    assert.equal(payment?.attended, 2);
    assert.equal(payment?.description, 'снова');
  });

  it('records every mark in the journal', () => {
    markPassedOutOf(store, '123456789012', 2, 4, TG_ID);
    markAllPassed(store, '123456789012', TG_ID);
    const count = (store as unknown as { db: { prepare(sql: string): { get(): { n: number } } } })
      .db.prepare('SELECT COUNT(*) AS n FROM checkins').get().n;
    assert.equal(count, 2);
  });
});

describe('parsePassedOutOf', () => {
  it('reads "2 из 4" and "2/4"', () => {
    assert.deepEqual(parsePassedOutOf('2 из 4'), { passed: 2, total: 4 });
    assert.deepEqual(parsePassedOutOf('2/4'), { passed: 2, total: 4 });
    assert.equal(parsePassedOutOf('два из четырёх'), null);
  });
});

describe('time search', () => {
  it('reads four digits as hours and minutes, with or without a colon', () => {
    assert.equal(parseTimeQuery('2041'), '20:41');
    assert.equal(parseTimeQuery('20:41'), '20:41');
    assert.equal(parseTimeQuery('2461'), null);
    assert.equal(parseTimeQuery('204'), null);
    assert.equal(parseTimeQuery('abcd'), null);
  });

  it('finds open payments made in that minute, any date, and skips closed ones', () => {
    const timed = new Store(':memory:');
    timed.upsertPayments([
      { rrn: '100000000001', amount: 20, quantity: 1, needsReview: false, paidAt: '2026-11-28 20:41:21', description: '' },
      { rrn: '100000000002', amount: 40, quantity: 2, needsReview: false, paidAt: '2026-11-29 20:41:05', description: '' },
      { rrn: '100000000003', amount: 60, quantity: 3, needsReview: false, paidAt: '2026-11-28 20:42:00', description: '' },
    ]);
    const found = findOpenByTime(timed, '20:41').map(p => p.rrn).sort();
    assert.deepEqual(found, ['100000000001', '100000000002']);

    markAllPassed(timed, '100000000001', TG_ID);
    assert.deepEqual(findOpenByTime(timed, '20:41').map(p => p.rrn), ['100000000002']);
    timed.close();
  });

  it('extracts HH:MM from the statement timestamp', () => {
    assert.equal(extractHhmm('2026-11-28 20:41:21'), '20:41');
    assert.equal(extractHhmm('2026-11-28 9:05:00'), '09:05');
    assert.equal(extractHhmm('2026-12-04'), null);
  });
});
