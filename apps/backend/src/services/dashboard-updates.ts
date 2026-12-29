import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';

const models = new Set(['Ticket', 'PaymentRefund', 'Venue', 'Zone', 'ZoneTable', 'Seat']);
const writes = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);
const waiting = new Set<() => void>();
let revision = randomUUID();
let pending = false;

export const dashboardRevision = () => revision;

// Coalesce group bookings and allow the surrounding transaction to commit.
// A bounded wait also reconciles writes from other processes and slow transactions.
export const notifyDashboard: Prisma.Middleware = async (params, next) => {
  const result = await next(params);
  if (!pending && params.model && models.has(params.model) && writes.has(params.action)
    && !(params.action.endsWith('Many') && result?.count === 0)) {
    pending = true;
    setTimeout(() => {
      pending = false;
      revision = randomUUID();
      for (const wake of waiting) wake();
    }, 300).unref();
  }
  return result;
};

export function waitForDashboard(previous: string, signal: AbortSignal): Promise<void> {
  if (previous !== revision || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    function wake() {
      clearTimeout(timer);
      waiting.delete(wake);
      signal.removeEventListener('abort', wake);
      resolve();
    }
    const timer = setTimeout(wake, 20000);
    waiting.add(wake);
    signal.addEventListener('abort', wake, { once: true });
  });
}
