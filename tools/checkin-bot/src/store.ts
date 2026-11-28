import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface PaymentRecord {
  rrn: string;
  amount: number;
  quantity: number;
  attended: number;
  closed: boolean;
  needsReview: boolean;
  paidAt: string | null;
  description: string;
}

export interface UpsertInput {
  rrn: string;
  amount: number;
  quantity: number;
  needsReview: boolean;
  paidAt: string | null;
  description: string;
}

interface PaymentRow {
  rrn: string;
  amount: number;
  quantity: number;
  attended: number;
  closed: number;
  needs_review: number;
  paid_at: string | null;
  description: string;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS payments (
    rrn          TEXT PRIMARY KEY,
    amount       REAL NOT NULL,
    quantity     INTEGER NOT NULL,
    attended     INTEGER NOT NULL DEFAULT 0,
    closed       INTEGER NOT NULL DEFAULT 0,
    needs_review INTEGER NOT NULL DEFAULT 0,
    paid_at      TEXT,
    description  TEXT NOT NULL DEFAULT '',
    uploaded_at  TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS checkins (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    rrn             TEXT NOT NULL,
    attended_after  INTEGER NOT NULL,
    by_tg_id        INTEGER NOT NULL,
    at              TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS checkins_rrn ON checkins (rrn);
`;

function toRecord(row: PaymentRow): PaymentRecord {
  return {
    rrn: row.rrn,
    amount: row.amount,
    quantity: row.quantity,
    attended: row.attended,
    closed: row.closed === 1,
    needsReview: row.needs_review === 1,
    paidAt: row.paid_at,
    description: row.description,
  };
}

/** SQLite storage for payments and check-in marks. */
export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  /**
   * Inserts new payments and refreshes the statement fields of known ones. Attendance and
   * the closed flag are never reset by a re-upload.
   */
  upsertPayments(inputs: UpsertInput[], now: Date = new Date()): { inserted: number; updated: number } {
    const find = this.db.prepare('SELECT rrn FROM payments WHERE rrn = ?');
    const insert = this.db.prepare(`
      INSERT INTO payments (rrn, amount, quantity, needs_review, paid_at, description, uploaded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const update = this.db.prepare(`
      UPDATE payments SET amount = ?, quantity = ?, needs_review = ?, paid_at = ?, description = ?
      WHERE rrn = ?
    `);

    let inserted = 0;
    let updated = 0;
    this.db.exec('BEGIN');
    try {
      for (const input of inputs) {
        const exists = find.get(input.rrn) !== undefined;
        if (exists) {
          update.run(input.amount, input.quantity, input.needsReview ? 1 : 0, input.paidAt, input.description, input.rrn);
          updated += 1;
        } else {
          insert.run(
            input.rrn, input.amount, input.quantity, input.needsReview ? 1 : 0,
            input.paidAt, input.description, now.toISOString(),
          );
          inserted += 1;
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return { inserted, updated };
  }

  getPayment(rrn: string): PaymentRecord | null {
    const row = this.db.prepare('SELECT * FROM payments WHERE rrn = ?').get(rrn) as PaymentRow | undefined;
    return row ? toRecord(row) : null;
  }

  /**
   * Clears every attendance mark so all groups are open again. The check-in journal is kept,
   * so the history of who was marked stays available. Returns how many payments were reset.
   */
  resetAttendance(): number {
    const result = this.db.prepare('UPDATE payments SET attended = 0, closed = 0 WHERE attended > 0 OR closed = 1').run();
    return Number(result.changes);
  }

  /** Totals for the door: how many tickets were sold, how many passed, how many are left. */
  stats(): { payments: number; closedPayments: number; tickets: number; passed: number; remaining: number } {
    const row = this.db.prepare(`
      SELECT
        COUNT(*) AS payments,
        COALESCE(SUM(closed), 0) AS closedPayments,
        COALESCE(SUM(quantity), 0) AS tickets,
        COALESCE(SUM(attended), 0) AS passed
      FROM payments
    `).get() as { payments: number; closedPayments: number; tickets: number; passed: number };
    return { ...row, remaining: row.tickets - row.passed };
  }

  /** All open payments, oldest first. Lookups by time filter this list. */
  listOpen(): PaymentRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM payments WHERE closed = 0 ORDER BY paid_at, rrn
    `).all() as unknown as PaymentRow[];
    return rows.map(toRecord);
  }

  /** Sets the attended count and closes the payment when everyone has passed. */
  recordAttendance(rrn: string, attended: number, byTgId: number, now: Date = new Date()): PaymentRecord {
    const current = this.getPayment(rrn);
    if (!current) throw new Error(`Платёж ${rrn} не найден`);
    const closed = attended >= current.quantity ? 1 : 0;

    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE payments SET attended = ?, closed = ? WHERE rrn = ?').run(attended, closed, rrn);
      this.db.prepare('INSERT INTO checkins (rrn, attended_after, by_tg_id, at) VALUES (?, ?, ?, ?)')
        .run(rrn, attended, byTgId, now.toISOString());
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return { ...current, attended, closed: closed === 1 };
  }
}
