import cron from 'node-cron';
import { deactivatePastVenues } from './afisha';
import { PrismaClient } from '@prisma/client';
import { createPaymentProvider, loadPaymentProviderConfig } from './payments/factory';
import { getBookingHoldMs, PaymentService } from './payments/payment-service';
import { getExpiryCronExpression } from './booking-expiry';
import {
  createEmailRuntime,
  type EmailJobProcessor,
} from './email';
import { createMetaConversions, loadMetaConversionsConfig, type MetaConversions } from './meta';

let started = false;

export function startCronJobs(options?: {
  prisma?: PrismaClient;
  paymentService?: PaymentService;
  emailJobProcessor?: EmailJobProcessor;
  metaConversions?: MetaConversions;
}): void {
  if (started || process.env.NODE_ENV === 'test') {
    return;
  }
  started = true;

  const prisma = options?.prisma ?? new PrismaClient();

  // createPaymentProvider() has a side effect for the mock provider: it overwrites
  // globalThis.__mockPaymentProvider (factory.ts), which the /api/mock-payments routes
  // read from to find the session a checkout just created. index.ts always passes an
  // already-built paymentService here, but this used to call createPaymentProvider()
  // unconditionally anyway -- clobbering the app's real mock instance (built in
  // createApp()) with a second, throwaway one whose session Map was always empty. Every
  // mock checkout would 404 with "Payment session not found" as soon as this ran, which
  // happens on every boot since index.ts calls startCronJobs() right after createApp().
  // Only build a provider (and trigger that side effect) when one isn't already injected.
  const paymentService =
    options?.paymentService ??
    (() => {
      const config = loadPaymentProviderConfig();
      const provider = createPaymentProvider(config);
      return new PaymentService({
        prisma,
        provider,
        publicAppUrl: config.publicAppUrl,
        webhookBaseUrl: config.webhookBaseUrl,
        bookingHoldMs: getBookingHoldMs(),
      });
    })();
  const emailJobProcessor =
    options?.emailJobProcessor ?? createEmailRuntime(prisma).processor;
  const metaConversions =
    options?.metaConversions ?? createMetaConversions(prisma, loadMetaConversionsConfig());

  const hidePastEvents = () => {
    void deactivatePastVenues(prisma).catch(error => console.error('[cron] venue expiry failed', error));
  };
  hidePastEvents();
  cron.schedule('* * * * *', hidePastEvents);

  // Expiry polls the bank once more for sessions that are about to expire, so a
  // payment made in the last seconds of the hold confirms instead of losing the race.
  const expiryCron = getExpiryCronExpression();
  cron.schedule(expiryCron, () => {
    void runExpiryJobs(paymentService)
      .then(({ expiredBookings, expiredPayments }) => {
        if (expiredBookings > 0) console.log(`[cron] expired ${expiredBookings} bookings`);
        if (expiredPayments > 0) console.log(`[cron] expired ${expiredPayments} payments`);
      })
      .catch(err => console.error('[cron] expiry failed:', err));
  });

  // Every minute: the webhook-less gateway is only ever polled, and a buyer who
  // paid but never came back to the site waits for this job for their ticket.
  cron.schedule('* * * * *', () => {
    void paymentService
      .reconcilePendingPayments()
      .then(count => {
        if (count > 0) console.log(`[cron] reconciled ${count} payments`);
      })
      .catch(err => console.error('[cron] payment reconcile failed:', err));
    void paymentService
      .reconcilePendingRefunds()
      .then(count => {
        if (count > 0) console.log(`[cron] settled ${count} pending refunds`);
      })
      .catch(err => console.error('[cron] refund reconcile failed:', err));
  });

  // Fallback for EmailJob outbox (primary kick is after payment webhook response)
  cron.schedule('* * * * *', () => {
    void emailJobProcessor.processBatch().then(result => {
      if (result.processed > 0) {
        console.log(`[cron] processed ${result.processed} email jobs`);
      }
    });
  });

  // Paid orders for Meta ads statistics; a no-op unless META_CAPI_ACCESS_TOKEN is set.
  cron.schedule('* * * * *', () => {
    void metaConversions
      .processBatch()
      .then(({ sent }) => {
        if (sent > 0) console.log(`[cron] sent ${sent} Meta purchase events`);
      })
      .catch(err => console.error('[cron] Meta conversions failed:', err));
  });
}

export async function runExpiryJobs(paymentService: PaymentService): Promise<{
  expiredBookings: number;
  expiredPayments: number;
}> {
  return paymentService.runExpiry();
}
