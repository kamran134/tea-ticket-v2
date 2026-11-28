import * as XLSX from 'xlsx';

/** One payment line from a bank statement. */
export interface StatementRow {
  rrn: string;
  amount: number;
  paidAt: string | null;
  description: string;
}

export interface ParsedStatement {
  rows: StatementRow[];
  /** Lines that had no RRN or no readable amount. */
  skipped: number;
}

const RRN_HEADERS = [/rrn/i, /retrieval/i];
const AMOUNT_HEADERS = [/^amount$/i, /сумм/i, /amount/i];
const DATE_HEADERS = [/date/i, /дата/i, /время/i];
const DESCRIPTION_HEADERS = [/descr/i, /опис/i, /назнач/i, /merchant/i];

function findColumn(headers: string[], patterns: RegExp[]): number {
  for (const pattern of patterns) {
    const index = headers.findIndex(h => pattern.test(h));
    if (index !== -1) return index;
  }
  return -1;
}

/** "1 234,50", "1234.5", 1234.5 → 1234.5. Returns null when the value is not a number. */
export function parseAmount(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\s\u00a0₼]/g, '');
  const normalized = cleaned.includes('.') ? cleaned.replace(/,/g, '') : cleaned.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  return Number(normalized);
}

/** Keeps only digits: RRN is numeric, and the statement may add spaces or dashes. */
export function normalizeRrn(raw: unknown): string {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) ? String(raw) : '';
  return typeof raw === 'string' ? raw.replace(/\D/g, '') : '';
}

/**
 * Reads a CSV or Excel statement. Columns are found by header names, because bank
 * exports differ in column order and language. Rows without an RRN or amount are skipped.
 */
/** Excel files are zip archives; anything else is treated as CSV text. */
function openWorkbook(data: Buffer): XLSX.WorkBook {
  const isZip = data.length > 1 && data[0] === 0x50 && data[1] === 0x4b;
  if (isZip) return XLSX.read(data, { type: 'buffer', raw: true });
  return XLSX.read(decodeCsv(data), { type: 'string', raw: true });
}

/**
 * Bank CSVs are usually UTF-8, sometimes Windows-1251. SheetJS would guess Latin-1 and
 * garble Cyrillic headers, so the text is decoded here first.
 */
function decodeCsv(data: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('windows-1251').decode(data);
  }
}

export function parseStatement(data: Buffer): ParsedStatement {
  const workbook = openWorkbook(data);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return { rows: [], skipped: 0 };

  const table = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true });
  const headerIndex = table.findIndex(row => row.some(cell => typeof cell === 'string' && RRN_HEADERS.some(p => p.test(cell))));
  if (headerIndex === -1) {
    throw new Error('В выписке не найден столбец RRN');
  }

  const headers = table[headerIndex].map(cell => String(cell ?? '').trim());
  const rrnCol = findColumn(headers, RRN_HEADERS);
  const amountCol = findColumn(headers, AMOUNT_HEADERS);
  const dateCol = findColumn(headers, DATE_HEADERS);
  const descCol = findColumn(headers, DESCRIPTION_HEADERS);
  if (amountCol === -1) {
    throw new Error('В выписке не найден столбец суммы');
  }

  const rows: StatementRow[] = [];
  let skipped = 0;
  for (const line of table.slice(headerIndex + 1)) {
    const rrn = normalizeRrn(line[rrnCol]);
    const amount = parseAmount(line[amountCol]);
    if (!rrn || amount === null) {
      if (line.some(cell => cell !== '')) skipped += 1;
      continue;
    }
    rows.push({
      rrn,
      amount,
      paidAt: dateCol === -1 ? null : String(line[dateCol] ?? '').trim() || null,
      description: descCol === -1 ? '' : String(line[descCol] ?? '').trim(),
    });
  }
  return { rows, skipped };
}

/** How many tickets a payment covers, given the price of one ticket. */
export function quantityFor(amount: number, unitPrice: number): { quantity: number; exact: boolean } {
  const raw = amount / unitPrice;
  const quantity = Math.round(raw);
  return { quantity, exact: Math.abs(raw - quantity) < 1e-6 && quantity > 0 };
}
