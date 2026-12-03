import { isTestMode } from '../../errors';
import { MockPaymentProvider } from './mock-provider';
import { KapitalProvider, loadKapitalConfig } from './kapital-provider';
import type { PaymentProvider } from './payment-provider';

export interface PaymentProviderConfig {
  provider: 'mock' | 'kapital';
  publicAppUrl: string;
  webhookBaseUrl: string;
  /** Set only for the mock provider. */
  mockWebhookSecret?: string;
}

export function loadPaymentProviderConfig(): PaymentProviderConfig {
  const provider = (process.env.PAYMENT_PROVIDER ?? 'kapital') as 'mock' | 'kapital';
  if (provider !== 'mock' && provider !== 'kapital') {
    throw new Error(`Unknown PAYMENT_PROVIDER: ${provider}`);
  }

  const publicAppUrl = process.env.PUBLIC_APP_URL ?? 'http://localhost:3001';

  return {
    provider,
    publicAppUrl,
    webhookBaseUrl: process.env.PAYMENT_WEBHOOK_BASE_URL ?? publicAppUrl,
    ...(provider === 'mock' ? { mockWebhookSecret: assertMockAllowed() } : {}),
  };
}

/**
 * The mock bank confirms any checkout with one click and accepts webhooks signed
 * with a shared secret, so it must never run where real buyers can reach it. It is
 * tied to TEST_MODE, which is already forbidden in production (it exposes the data
 * reset routes), and it needs an explicit secret — there is no public default.
 */
function assertMockAllowed(): string {
  if (!isTestMode()) {
    throw new Error('PAYMENT_PROVIDER=mock is allowed only with TEST_MODE=true (never in production)');
  }
  const secret = process.env.MOCK_WEBHOOK_SECRET?.trim();
  if (!secret) {
    throw new Error('PAYMENT_PROVIDER=mock requires MOCK_WEBHOOK_SECRET');
  }
  return secret;
}

export function createPaymentProvider(config?: PaymentProviderConfig): PaymentProvider {
  const cfg = config ?? loadPaymentProviderConfig();

  switch (cfg.provider) {
    case 'mock': {
      const mock = new MockPaymentProvider(cfg.publicAppUrl, cfg.mockWebhookSecret ?? assertMockAllowed());
      globalThis.__mockPaymentProvider = mock;
      return mock;
    }
    case 'kapital': {
      return new KapitalProvider(loadKapitalConfig());
    }
    default:
      throw new Error(`Unknown PAYMENT_PROVIDER: ${cfg.provider as string}`);
  }
}
