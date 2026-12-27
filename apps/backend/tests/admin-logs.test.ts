import { describe, expect, it } from 'vitest';
import { explainResult, logQuery, logSql } from '../src/services/admin-logs';
import { clientDetails, errorSummary } from '../src/services/payment-diagnostics';

const period = { from: '2026-12-27', to: '2026-12-27' };

describe('admin logs', () => {
  it('separates the referral from browser detection and drops arbitrary input', () => {
    expect(clientDetails('iPhone Safari/16', 'telegram')).toBe('iOS · Safari · источник telegram');
    expect(clientDetails('Android; wv) Chrome/123', 'secret')).toBe('Android · Android WebView');
    expect(clientDetails('Android Telegram/10.1 secret')).toBe('Android · Telegram');
    const err = Object.assign(new Error('sensitive'), {
      name: 'KapitalApiError', httpStatus: 400, errorCode: 'BadOrder',
    });
    expect(errorSummary(err)).toBe('Kapital HTTP 400 · BadOrder');
  });
  it('includes the full Baku day and binds the phone as a parameter', () => {
    const sql = logSql(logQuery.parse({ ...period, search: '+994 50 1234567' }));
    expect(sql.values).toContainEqual(new Date('2026-12-26T20:00:00Z'));
    expect(sql.values).toContainEqual(new Date('2026-12-27T20:00:00Z'));
    expect(sql.values).toContain('994501234567');
    expect(sql.text).not.toContain('99450');
  });

  it('rejects invalid ranges, incomplete cursors and unknown sources', () => {
    for (const input of [{ from: '2026-12-28' }, { from: '2026-02-30' }, { key: 'p:1' }, { category: 'other' }, { limit: 501 }]) {
      expect(logQuery.safeParse({ ...period, ...input }).success).toBe(false);
    }
  });

  it('retains bank codes and explains only known ones', () => {
    const row = { venue: null, key: 'x:1', event: 'Ошибка оплаты', time: new Date(), status: 'FAILED',
      amount: '20', reference: '1', checkout: '2', detail: 'kapital · pmo:6' };
    expect(explainResult(row).detail).toContain('pmo:6 · Strong customer authentication required');
    expect(explainResult({ ...row, detail: 'kapital · pmo:999' }).detail).toBe('kapital · pmo:999');
  });
});
