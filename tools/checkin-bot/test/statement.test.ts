import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { normalizeRrn, parseAmount, parseStatement, quantityFor } from '../src/statement';

function csv(text: string): Buffer {
  return Buffer.from(text, 'utf8');
}

describe('parseAmount', () => {
  it('reads spaces, comma decimals and plain numbers', () => {
    assert.equal(parseAmount('1 234,50'), 1234.5);
    assert.equal(parseAmount('1234.5'), 1234.5);
    assert.equal(parseAmount(40), 40);
    assert.equal(parseAmount('ошибка'), null);
  });
});

describe('normalizeRrn', () => {
  it('keeps digits only', () => {
    assert.equal(normalizeRrn('123-456 789012'), '123456789012');
    assert.equal(normalizeRrn(123456789012), '123456789012');
  });
});

describe('parseStatement', () => {
  it('finds columns by header and skips lines without RRN or amount', () => {
    const data = csv([
      'Дата,RRN,Сумма,Описание',
      '2026-12-04,123456789012,40,Оплата билетов',
      '2026-12-04,,15,Комиссия',
      '2026-12-04,998877665544,не число,Ошибка',
      '2026-12-05,555444333222,20,Оплата',
    ].join('\n'));
    const result = parseStatement(data);
    assert.equal(result.rows.length, 2);
    assert.deepEqual(result.rows[0], {
      rrn: '123456789012',
      amount: 40,
      paidAt: '2026-12-04',
      description: 'Оплата билетов',
    });
    assert.equal(result.skipped, 2);
  });

  it('reads an Excel workbook where RRN is a number', () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['RRN', 'Amount'],
      [123456789012, 60],
    ]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Sheet1');
    const data = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const result = parseStatement(data);
    assert.equal(result.rows[0].rrn, '123456789012');
    assert.equal(result.rows[0].amount, 60);
  });

  it('rejects a file without an RRN column', () => {
    assert.throws(() => parseStatement(csv('Дата,Сумма\n2026-12-04,40')), /RRN/);
  });
});

describe('quantityFor', () => {
  it('divides the amount by the ticket price and flags inexact results', () => {
    assert.deepEqual(quantityFor(80, 20), { quantity: 4, exact: true });
    assert.deepEqual(quantityFor(50, 20), { quantity: 3, exact: false });
  });
});
