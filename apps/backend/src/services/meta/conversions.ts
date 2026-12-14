import { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { MetaConversionsConfig } from './config';
import {
  createMetaEventSender,
  MetaConversionError,
  type MetaEventSender,
  type MetaPurchaseEvent,
} from './conversions-api';

const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 6;
const STALE_LOCK_MS = 10 * 60_000;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
/** Meta rejects web events older than this. */
const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60_000;
/** A payment still unpaid by then never will be (see LATE_PAYMENT_WINDOW_MS). */
const UNPAID_RETENTION_MS = 24 * 60 * 60_000;
const USER_AGENT_MAX_LENGTH = 512;
/**
 * Payments are in manat, Meta gets dollars. The manat is pegged at 1.70 per dollar. Keep in
 * step with the browser pixel (frontend lib/analytics/metaPixel.ts): both report the same sale.
 */
const AZN_PER_USD = 1.7;

/** What identifies the browser to Meta. Dropped as soon as the event is settled. */
const CLEARED_ATTRIBUTION = { fbp: null, fbc: null, clientIp: null, clientUserAgent: null };

const metaCookie = z.string().max(500).regex(/^fb\.\d+\.\d+\.[\w.-]+$/);

/** Cookies come from the browser and are optional: a bad value is ignored, never an error. */
export const metaAttributionSchema = z
  .object({
    fbp: metaCookie.optional().catch(undefined),
    fbc: metaCookie.optional().catch(undefined),
  })
  .optional()
  .catch(undefined);

export interface PurchaseAttribution {
  fbp?: string;
  fbc?: string;
  clientIp?: string;
  clientUserAgent?: string;
}

/**
 * Reports paid orders to Meta from the server. The browser pixel misses buyers who never
 * come back from the bank page or block ads; both report the same event id.
 *
 * A row is created when the buyer leaves for the bank (WAITING), is released in the
 * transaction that confirms the payment (PENDING) and is sent by the cron.
 */
export interface MetaConversions {
  recordAttribution(paymentId: string, attribution: PurchaseAttribution): Promise<void>;
  processBatch(): Promise<{ sent: number }>;
}

/** No row means analytics was off when the payment started: nothing to report. */
export async function enqueueMetaPurchase(tx: Prisma.TransactionClient, paymentId: string): Promise<void> {
  await tx.metaConversion.updateMany({
    where: { paymentId, status: 'WAITING' },
    data: { status: 'PENDING', nextAttemptAt: new Date() },
  });
}

export function createMetaConversions(
  prisma: PrismaClient,
  config: MetaConversionsConfig | null,
  sender?: MetaEventSender,
): MetaConversions {
  if (!config) {
    return {
      recordAttribution: () => Promise.resolve(),
      processBatch: () => Promise.resolve({ sent: 0 }),
    };
  }
  const { publicFrontendUrl } = config;
  const send = sender ?? createMetaEventSender(config);
  let running = false;

  /** Never throws: the buyer must reach the bank page whatever happens here. */
  async function recordAttribution(paymentId: string, attribution: PurchaseAttribution): Promise<void> {
    const data = {
      fbp: attribution.fbp ?? null,
      fbc: attribution.fbc ?? null,
      clientIp: attribution.clientIp ?? null,
      clientUserAgent: attribution.clientUserAgent?.slice(0, USER_AGENT_MAX_LENGTH) ?? null,
    };
    try {
      // «Pay» pressed again returns the same payment, possibly from another browser.
      const updated = await prisma.metaConversion.updateMany({
        where: { paymentId, status: 'WAITING' },
        data,
      });
      if (updated.count === 0) {
        await prisma.metaConversion.createMany({ data: [{ paymentId, ...data }], skipDuplicates: true });
      }
    } catch (err) {
      console.error(`[meta] attribution not recorded payment=${paymentId}:`, err);
    }
  }

  async function housekeeping(now: number): Promise<void> {
    await prisma.metaConversion.updateMany({
      where: { status: 'PROCESSING', lockedAt: { lt: new Date(now - STALE_LOCK_MS) } },
      data: { status: 'PENDING', lockedAt: null },
    });
    await prisma.metaConversion.deleteMany({
      where: { status: 'WAITING', createdAt: { lt: new Date(now - UNPAID_RETENTION_MS) } },
    });
  }

  async function buildEvent(conversion: {
    paymentId: string;
    fbp: string | null;
    fbc: string | null;
    clientIp: string | null;
    clientUserAgent: string | null;
  }): Promise<MetaPurchaseEvent> {
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: conversion.paymentId } });
    const paidAt = payment.paidAt ?? payment.updatedAt;
    if (Date.now() - paidAt.getTime() > MAX_EVENT_AGE_MS) {
      throw new MetaConversionError('TOO_OLD', true);
    }
    const tickets = await prisma.ticket.findMany({
      where: { OR: [{ id: payment.checkoutId }, { groupId: payment.checkoutId }] },
      select: { venue: { select: { slug: true } } },
    });
    if (tickets.length === 0) throw new MetaConversionError('MISSING_TICKETS', true);
    const { slug } = tickets[0].venue;

    return {
      event_name: 'Purchase',
      event_time: Math.floor(paidAt.getTime() / 1000),
      event_id: payment.id,
      action_source: 'website',
      // The event page, not the ticket page: the ticket URL is the ticket itself.
      event_source_url: `${publicFrontendUrl}/e/${encodeURIComponent(slug)}`,
      user_data: {
        ...(conversion.clientIp && { client_ip_address: conversion.clientIp }),
        ...(conversion.clientUserAgent && { client_user_agent: conversion.clientUserAgent }),
        ...(conversion.fbp && { fbp: conversion.fbp }),
        ...(conversion.fbc && { fbc: conversion.fbc }),
      },
      custom_data: {
        currency: 'USD',
        value: Math.round((payment.amount.toNumber() / AZN_PER_USD) * 100) / 100,
        content_type: 'product',
        content_ids: [slug],
        num_items: tickets.length,
      },
    };
  }

  async function processOne(id: string): Promise<boolean> {
    const claimed = await prisma.metaConversion.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'PROCESSING', lockedAt: new Date(), attempts: { increment: 1 } },
    });
    if (claimed.count === 0) return false;
    const conversion = await prisma.metaConversion.findUnique({ where: { id } });
    if (!conversion) return false;

    try {
      await send(await buildEvent(conversion));
    } catch (err) {
      const code = err instanceof MetaConversionError ? err.code : 'UNKNOWN';
      const permanent = err instanceof MetaConversionError && err.permanent;
      const failed = permanent || conversion.attempts >= MAX_ATTEMPTS;
      const delay = RETRY_DELAYS_MS[Math.min(conversion.attempts, RETRY_DELAYS_MS.length) - 1];
      await prisma.metaConversion.update({
        where: { id },
        data: {
          lockedAt: null,
          lastError: code,
          ...(failed
            ? { status: 'FAILED', ...CLEARED_ATTRIBUTION }
            : { status: 'PENDING', nextAttemptAt: new Date(Date.now() + delay) }),
        },
      });
      console.error(
        `[meta] purchase ${failed ? 'failed' : 'will be retried'} payment=${conversion.paymentId} ` +
          `attempt=${conversion.attempts} reason=${code}`,
      );
      return false;
    }

    // Outside the try: a database error here must not count as a refusal by Meta. The row
    // stays locked and is sent again later; Meta drops the repeat by its event id.
    await prisma.metaConversion.update({
      where: { id },
      data: { status: 'SENT', lockedAt: null, lastError: null, ...CLEARED_ATTRIBUTION },
    });
    return true;
  }

  async function processBatch(): Promise<{ sent: number }> {
    if (running) return { sent: 0 };
    running = true;
    try {
      const now = Date.now();
      await housekeeping(now);
      const due = await prisma.metaConversion.findMany({
        where: { status: 'PENDING', nextAttemptAt: { lte: new Date(now) } },
        orderBy: { nextAttemptAt: 'asc' },
        take: BATCH_SIZE,
        select: { id: true },
      });
      let sent = 0;
      for (const { id } of due) {
        if (await processOne(id)) sent++;
      }
      return { sent };
    } finally {
      running = false;
    }
  }

  return { recordAttribution, processBatch };
}
