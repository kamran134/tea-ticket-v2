import { describe, expect, it } from 'vitest';
import { buyerInfo, type OrderInfo } from '../src/services/log-buyers';

const order: OrderInfo = {
  cid: 'a', name: 'Buyer', phone: '+994 50 1234567', tel: '994501234567', mail: 'a@example.org',
  email: 'A@example.org', venue_id: 'v', booked: new Date(100), paid: null, failed: new Date(200),
  active: false, review: false, expired: true, confirmed: false, recipient: null, delivery: null,
};
const paid = { ...order, cid: 'b', booked: new Date(300), paid: new Date(400), failed: null, expired: false, confirmed: true };

describe('buyer log annotations', () => {
  it('links a new paid order by either direct contact for the same venue', () => {
    for (const peer of [{ ...paid, tel: null }, { ...paid, mail: null }]) {
      expect(buyerInfo(order, [order, peer]).flags).toEqual(['Повторная бронь', 'Позже оплачен другой заказ']);
    }
  });
  it('does not merge missing contacts, other venues or an earlier purchase', () => {
    for (const peer of [{ ...paid, tel: null, mail: null }, { ...paid, venue_id: 'different' }]) {
      expect(buyerInfo(order, [order, peer]).flags).toEqual(['Заказ не оплачен']);
    }
    expect(buyerInfo(order, [order, { ...paid, booked: new Date(50) }]).flags).toContain('Заказ не оплачен');
  });
  it('distinguishes payment retries, possible duplicates and bounced mail', () => {
    const retry = { ...order, paid: new Date(250), delivery: 'BOUNCED' };
    const flags = buyerInfo(retry, [retry, paid]).flags;
    expect(flags).toContain('Оплатил после ошибки');
    expect(flags).toContain('Возможная двойная покупка');
    expect(flags).toContain('Письмо не доставлено');
    expect(buyerInfo(paid, [paid, { ...order, confirmed: true }]).flags).not.toContain('Возможная двойная покупка');
  });
  it('does not flag pending, refunded or review orders as abandoned', () => {
    for (const state of [{ active: true }, { confirmed: true }, { review: true }]) {
      expect(buyerInfo({ ...order, ...state }, []).flags).not.toContain('Заказ не оплачен');
    }
  });
});
