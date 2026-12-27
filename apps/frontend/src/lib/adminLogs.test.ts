import { expect, it } from 'vitest';
import type { LogEntry } from '../types';
import { contactMatch, csvLine, exportCells, exportColumns } from './adminLogs';

it('quotes CSV cells and prevents spreadsheet formulas', () => {
  expect(csvLine(['а;"б"', null, ' =1+2'])).toBe(`"а;""б""";"";"' =1+2"\r\n`);
});

const buyer = { name: 'Test User', phone: '+994 50 1234567', email: 'test@example.org',
  recipient: 'mail@example.org', delivery: 'BOUNCED', flags: ['Письмо не доставлено'] };
const row: LogEntry = { key: 'p:p', time: '2026-12-25T09:00:00Z', reference: 'p', checkout: 'a',
  amount: '20', status: 'FAILED', detail: 'kapital', venue: 'Concert', event: 'Оплата', buyer };

it('exports contacts only on explicit opt-in, preserving mail status in both modes', () => {
  const plain = exportCells(row, false);
  expect(plain).toHaveLength(exportColumns(false).length);
  expect(plain).toContain('Отклонено почтовым сервером');
  expect(csvLine(plain)).not.toMatch(/Test User|994|@/);
  expect(exportCells({ ...row, key: 'a:1', detail: 'admin@example.org' }, false)).not.toContain('admin@example.org');
  const full = exportCells(row, true);
  expect(full).toHaveLength(exportColumns(true).length);
  expect(full.slice(-4)).toEqual([buyer.name, buyer.phone, buyer.email, buyer.recipient]);
});

it('identifies matching email and normalized phone', () => {
  const related = { ...row, checkout: 'b', buyer: { ...buyer, phone: '994501234567', email: 'TEST@example.org' } };
  expect(contactMatch(row, related)).toBe('телефон и email');
  expect(contactMatch(row, { ...related, buyer: { ...buyer, phone: null } })).toBe('email');
});
