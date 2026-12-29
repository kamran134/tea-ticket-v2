import { expect, it, vi } from 'vitest';
import { liveMetrics, summarizeSales } from '../src/services/sales-dashboard';
import { dashboardRevision, notifyDashboard, waitForDashboard } from '../src/services/dashboard-updates';

const ticket = {
  id: 'paid', price: 18.15, listPrice: 20, discountAmount: 1.85,
  status: 'CONFIRMED' as const, createdAt: new Date(61000),
};

it('counts paid and staff separately and includes free admissions only on the timeline', () => {
  expect(summarizeSales([
    ticket,
    { ...ticket, id: 'staff', price: 0, discountAmount: 20 },
    { ...ticket, id: 'free', price: 0, listPrice: 0, discountAmount: 0 },
    { ...ticket, id: 'hold', status: 'BOOKED' },
  ], new Map())).toEqual({ paid: 1, staff: 1, revenue: 18.15, changes: [[60000, 3]] });
});

it('keeps the original sale and subtracts the refund in its own minute', () => {
  expect(summarizeSales([
    { ...ticket, status: 'REFUNDED' },
  ], new Map([['paid', new Date(182000)]]))).toEqual({
    paid: 0, staff: 0, revenue: 0, changes: [[60000, 1], [180000, -1]],
  });
});

it('splits the last hour at Baku midnight and ignores expired holds', () => {
  const now = Date.parse('2026-12-29T20:15:00Z');
  const sale = { ...ticket, confirmedAt: new Date(now), checkedIn: false, expiresAt: null };
  expect(liveMetrics([
    sale,
    { ...sale, confirmedAt: new Date(now - 1800000), checkedIn: true },
    { ...sale, status: 'BOOKED', expiresAt: new Date(now - 1) },
    { ...sale, status: 'BOOKED', expiresAt: new Date(now + 1) },
    { ...sale, status: 'PENDING' },
    { ...sale, status: 'REFUNDED' },
    { ...sale, price: 0 },
  ], now)).toEqual({
    todayPaid: 1, todayRevenue: 18.15, hourPaid: 2, hourRevenue: 36.3,
    held: 2, confirmed: 3, checkedIn: 1,
  });
});

it('wakes open dashboards on a write and catches changes between requests', async () => {
  const before = dashboardRevision();
  const signal = new AbortController().signal;
  const waiting = waitForDashboard(before, signal);
  await notifyDashboard({
    model: 'Ticket', action: 'updateMany', args: {}, dataPath: [], runInTransaction: false,
  }, async () => ({ count: 2 }));
  await waiting;
  expect(dashboardRevision()).not.toBe(before);
  await waitForDashboard(before, signal);
}, 2000);

it('reconciles even without a notification and releases cancelled waits', async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const first = waitForDashboard(dashboardRevision(), controller.signal);
    await vi.advanceTimersByTimeAsync(20000);
    await first;
    const second = waitForDashboard(dashboardRevision(), controller.signal);
    controller.abort();
    await second;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
