import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, formatPayment, formatTimeHeader } from '../src/format';
import type { PaymentRecord } from '../src/store';

function payment(overrides: Partial<PaymentRecord>): PaymentRecord {
  return {
    rrn: '272119705',
    amount: 60,
    quantity: 3,
    attended: 0,
    closed: false,
    needsReview: false,
    paidAt: '2026-11-28 20:41:21',
    description: '',
    ...overrides,
  };
}

describe('escapeHtml', () => {
  it('escapes the characters Telegram HTML treats as markup', () => {
    assert.equal(escapeHtml('<b>&</b>'), '&lt;b&gt;&amp;&lt;/b&gt;');
  });
});

describe('formatPayment', () => {
  it('shows the time first and the untouched state', () => {
    const text = formatPayment(payment({}));
    assert.ok(text.startsWith('🕒 <b>2026-11-28 20:41:21</b>'));
    assert.ok(text.includes('⚪ не отмечено, билетов 3'));
    assert.ok(text.includes('<code>272119705</code>'));
  });

  it('shows the partial state with how many are left', () => {
    const text = formatPayment(payment({ attended: 1 }));
    assert.ok(text.includes('🟡 прошло 1 из 3, осталось 2'));
  });

  it('shows the closed state', () => {
    const text = formatPayment(payment({ attended: 3, closed: true }));
    assert.ok(text.includes('✅ все прошли'));
  });

  it('flags a payment that does not divide by the ticket price', () => {
    const text = formatPayment(payment({ needsReview: true }));
    assert.ok(text.includes('проверьте'));
  });
});

describe('formatTimeHeader', () => {
  it('reports an empty minute and a count otherwise', () => {
    assert.equal(formatTimeHeader('09:00', 0), 'Оплат в <b>09:00</b> среди открытых нет.');
    assert.equal(formatTimeHeader('20:41', 2), '🔍 Открытые оплаты в <b>20:41</b>: 2');
  });
});
