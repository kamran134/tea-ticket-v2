import type { Prisma, Ticket } from '@prisma/client';
import { prisma } from '../db';
import { isSellableZone } from './general-admission';

type Sale = Pick<Ticket, 'id' | 'status' | 'price' | 'listPrice' | 'discountAmount' | 'createdAt'>;
const cents = (amount: number) => Math.round(amount * 100);
const bakuDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Baku' });

export function summarizeSales(tickets: Sale[], refunds: Map<string, Date>) {
  let paid = 0, staff = 0, revenue = 0;
  const minutes = new Map<number, number>();
  function change(time: Date, delta: number) {
    const minute = Math.floor(time.getTime() / 60000) * 60000;
    minutes.set(minute, (minutes.get(minute) ?? 0) + delta);
  }
  for (const ticket of tickets) {
    if (ticket.status === 'REFUNDED') {
      const refund = refunds.get(ticket.id);
      if (refund) {
        change(ticket.createdAt, 1);
        change(refund, -1);
      }
      continue;
    }
    if (ticket.status !== 'CONFIRMED') continue;
    change(ticket.createdAt, 1);
    if (ticket.price > 0) {
      paid++;
      revenue += cents(ticket.price);
    } else if (ticket.price === 0 && ticket.discountAmount > 0 &&
      cents(ticket.discountAmount) === cents(ticket.listPrice ?? ticket.discountAmount)) {
      staff++;
    }
  }
  return { paid, staff, revenue: revenue / 100, changes: [...minutes].sort(([a], [b]) => a - b) };
}

type LiveTicket = Sale & Pick<Ticket, 'confirmedAt' | 'checkedIn' | 'expiresAt'>;

export function liveMetrics(tickets: LiveTicket[], now: number) {
  const today = bakuDay.format(now);
  let todayPaid = 0, todayRevenue = 0, hourPaid = 0, hourRevenue = 0;
  let held = 0, confirmed = 0, checkedIn = 0;
  for (const t of tickets) {
    if (t.status === 'PENDING' || (t.status === 'BOOKED' && (!t.expiresAt || t.expiresAt.getTime() > now))) {
      held++;
    }
    if (t.status !== 'CONFIRMED') continue;
    confirmed++;
    if (t.checkedIn) checkedIn++;
    if (t.price <= 0) continue;
    const sold = (t.confirmedAt ?? t.createdAt).getTime();
    if (sold > now) continue;
    if (bakuDay.format(sold) === today) {
      todayPaid++;
      todayRevenue += cents(t.price);
    }
    if (sold > now - 3600000) {
      hourPaid++;
      hourRevenue += cents(t.price);
    }
  }
  return { todayPaid, todayRevenue: todayRevenue / 100, hourPaid, hourRevenue: hourRevenue / 100,
    held, confirmed, checkedIn };
}

export async function salesDashboard(scope: Prisma.VenueWhereInput) {
  const venues = await prisma.venue.findMany({
    where: scope,
    orderBy: { date: { sort: 'asc', nulls: 'last' } },
    select: {
      id: true, name: true, date: true, active: true, createdAt: true,
      generalAdmission: true, admissionZoneId: true,
      zones: { select: {
        id: true, type: true, capacity: true, _count: { select: { seats: true } },
        tables: { select: { chairCount: true } },
      } },
      tickets: {
        where: { status: { in: ['CONFIRMED', 'REFUNDED', 'BOOKED', 'PENDING'] } },
        select: { id: true, status: true, price: true, listPrice: true, discountAmount: true, createdAt: true,
          checkedIn: true, confirmedAt: true, expiresAt: true },
      },
    },
  });
  const active = venues.filter(v => v.active);
  const ids = active.flatMap(v => v.tickets.filter(t => t.status === 'REFUNDED').map(t => t.id));
  const refunds = new Map<string, Date>();
  if (ids.length) {
    const rows = await prisma.paymentRefund.findMany({
      where: { status: 'SUCCEEDED', ticketIds: { hasSome: ids } },
      select: { ticketIds: true, createdAt: true, resolvedAt: true },
    });
    for (const row of rows) {
      for (const id of row.ticketIds) refunds.set(id, row.resolvedAt ?? row.createdAt);
    }
  }

  // The TV daily chart includes archived events. Only active events have live curves.
  const days = new Map<string, number>();
  for (const venue of venues) {
    for (const ticket of venue.tickets) {
      if (ticket.status !== 'CONFIRMED') continue;
      const day = bakuDay.format(ticket.createdAt);
      days.set(day, (days.get(day) ?? 0) + cents(ticket.price));
    }
  }
  const now = Date.now();
  return {
    now,
    daily: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, amount]) => ({ date, revenue: amount / 100 })),
    events: active.map(v => ({
      id: v.id, name: v.name, date: v.date, start: v.createdAt.getTime(),
      capacity: v.zones.filter(z => isSellableZone(v, z.id)).reduce((sum, z) => sum + (
        z.type === 'SEATED' ? z._count.seats :
        z.type === 'TABLE' ? z.tables.reduce((n, t) => n + t.chairCount, 0) : z.capacity
      ), 0),
      ...summarizeSales(v.tickets, refunds),
      ...liveMetrics(v.tickets, now),
    })),
  };
}
