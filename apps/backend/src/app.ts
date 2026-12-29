import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import { prisma as sharedPrisma } from './db';
import { authRouter } from './routes/auth';
import { adminUsersRouter } from './routes/admin-users';
import { permissionsRouter, rolesRouter } from './routes/roles';
import { auditLogRouter } from './routes/audit-log';
import { ticketsRouter, setTicketsEmailProcessor, setTicketsPaymentService } from './routes/tickets';
import { venuesRouter } from './routes/venues';
import { zonesRouter } from './routes/zones';
import { gridTemplatesRouter } from './routes/grid-templates';
import { promoCodesRouter } from './routes/promo-codes';
import { giftRouter } from './routes/gifts';
import { paymentsRouter } from './routes/payments';
import { createWebhookHandler } from './routes/webhooks';
import { createResendWebhookHandler } from './routes/resend-webhooks';
import { createResendInboundWebhookHandler } from './routes/resend-inbound';
import { inboundEmailsRouter } from './routes/inbound-emails';
import { seoRouter } from './routes/seo';
import { loadSeoIndexingEnabled } from './services/seo/indexing';
import { buyRouter } from './routes/buy';
import { checkinRouter } from './routes/checkin';
import { contactsRouter } from './routes/contacts';
import { guestRouter } from './routes/guests';
import { checkinPassesRouter } from './routes/checkin-passes';
import { mockPaymentsRouter } from './routes/mock-payments';
import { testRouter } from './routes/test';
import { isTestMode } from './errors';
import { requestIdMiddleware } from './middleware/requestId';
import { createPaymentProvider, loadPaymentProviderConfig } from './services/payments/factory';
import {
  getBookingHoldMs,
  PaymentService,
} from './services/payments/payment-service';
import {
  createEmailRuntime,
  type EmailConfig,
  type EmailJobProcessor,
  type TicketEmailSender,
} from './services/email';
import { createMetaConversions, loadMetaConversionsConfig, type MetaConversions } from './services/meta';

export interface AppContext {
  app: Express;
  prisma: PrismaClient;
  paymentService: PaymentService;
  emailJobProcessor: EmailJobProcessor;
  emailConfig: EmailConfig;
  metaConversions: MetaConversions;
}

export function createApp(options?: {
  prisma?: PrismaClient;
  paymentService?: PaymentService;
  emailSender?: TicketEmailSender;
  metaConversions?: MetaConversions;
}): AppContext {
  const prisma = options?.prisma ?? sharedPrisma;
  const providerConfig = loadPaymentProviderConfig();
  const provider = createPaymentProvider(providerConfig);

  const paymentService = options?.paymentService ?? new PaymentService({
    prisma,
    provider,
    publicAppUrl: providerConfig.publicAppUrl,
    webhookBaseUrl: providerConfig.webhookBaseUrl,
    bookingHoldMs: getBookingHoldMs(),
  });

  const emailRuntime = createEmailRuntime(prisma, {
    sender: options?.emailSender,
  });
  const metaConversions =
    options?.metaConversions ?? createMetaConversions(prisma, loadMetaConversionsConfig());
  setTicketsEmailProcessor(emailRuntime.processor);
  setTicketsPaymentService(paymentService);

  const app = express();
  const UPLOADS_DIR = process.env.UPLOADS_DIR ?? '/app/uploads';

  // Production traffic passes through one nginx proxy. This keeps req.ip
  // client-specific so the authentication rate limiter works correctly.
  app.set('trust proxy', 1);

  app.use(helmet());
  // Staging must never be indexed, whatever the route. Production sends no such header.
  if (!loadSeoIndexingEnabled()) {
    app.use((_req, res, next) => {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      next();
    });
  }
  app.use(requestIdMiddleware);
  app.use(cors({ origin: process.env.CORS_ORIGIN ?? '*' }));

  // Webhook до JSON parser — см. routes/webhooks.ts
  app.post(
    '/api/webhooks/payments/:provider',
    express.raw({ type: 'application/json', limit: '1mb' }),
    createWebhookHandler(paymentService, emailRuntime.processor),
  );

  app.post(
    '/api/webhooks/resend',
    express.raw({ type: 'application/json', limit: '1mb' }),
    createResendWebhookHandler(prisma, emailRuntime.config),
  );

  app.post(
    '/api/resend/inbound',
    express.raw({ type: 'application/json', limit: '1mb' }),
    createResendInboundWebhookHandler(prisma),
  );

  app.use(express.json({ limit: '10mb' }));
  // Receipts contain sensitive payment data and are only available through
  // the authenticated ticket receipt route.
  app.use('/uploads/receipts', (_req, res) => {
    res.status(404).json({ success: false, error: 'Not found' });
  });
  app.use('/uploads', express.static(join(UPLOADS_DIR)));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/admin-users', adminUsersRouter);
  app.use('/api/roles', rolesRouter);
  app.use('/api/permissions', permissionsRouter);
  app.use('/api/audit-log', auditLogRouter);
  app.use('/api/inbound-emails', inboundEmailsRouter);
  app.use('/api/tickets', ticketsRouter);
  app.use('/api/venues/:venueId/checkin-passes', checkinPassesRouter);
  app.use('/api/contact-templates', contactsRouter);
  app.use('/api/guests', guestRouter);
  app.use('/api/venues', venuesRouter);
  app.use('/api/checkin', checkinRouter);
  app.use('/api/zones', zonesRouter);
  app.use('/api/grid-templates', gridTemplatesRouter);
  app.use('/api/promo-codes', promoCodesRouter);
  app.use('/api/gifts', giftRouter(paymentService, emailRuntime.config.enabled || !!options?.emailSender || providerConfig.provider === 'mock'));
  app.use('/api/payments', paymentsRouter(paymentService, metaConversions));
  app.use('/api/seo', seoRouter);
  app.use('/buy', buyRouter);

  // /api/test seeds and wipes data, so it is gated twice: the router itself 404s unless
  // TEST_MODE is on, and outside TEST_MODE it is never mounted in the first place. The
  // second gate is what survives someone later refactoring the guard out of the router.
  if (isTestMode()) {
    app.use('/api/test', testRouter(paymentService));
  }

  // Mock hosted page — только для PAYMENT_PROVIDER=mock
  if (providerConfig.provider === 'mock') {
    app.use('/api/mock-payments', mockPaymentsRouter());
  }

  return {
    app,
    prisma,
    paymentService,
    emailJobProcessor: emailRuntime.processor,
    emailConfig: emailRuntime.config,
    metaConversions,
  };
}
