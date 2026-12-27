import { expect, it } from 'vitest';
import { csvLine } from './adminLogs';

it('quotes CSV cells and prevents spreadsheet formulas', () => {
  expect(csvLine(['а;"б"', null, ' =1+2'])).toBe(`"а;""б""";"";"' =1+2"\r\n`);
});
