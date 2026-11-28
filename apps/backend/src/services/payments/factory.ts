import { MockPaymentProvider } from './mock-provider';
import { KapitalProvider, loadKapitalConfig } from './kapital-provider';
import type { PaymentProvider } from './payment-provider';

/**
 * 'none' turns online acquiring off completely: no provider is built, no payment
 * routes or webhooks are mounted, and buyers pay through static links instead.
 */
export type PaymentProviderName = 'mock' | 'kapital' | 'none';

export interface PaymentProviderConfig {
  provider: PaymentProviderName;
  publicAppUrl: string;
  webhookBaseUrl: string;
  mockWebhookSecret: string;
}

export function loadPaymentProviderConfig(): PaymentProviderConfig {
  const provider = (process.env.PAYMENT_PROVIDER ?? 'kapital') as PaymentProviderName;
  if (provider !== 'mock' && provider !== 'kapital' && provider !== 'none') {
    throw new Error(`Unknown PAYMENT_PROVIDER: ${provider}`);
  }

  const publicAppUrl = process.env.PUBLIC_APP_URL ?? 'http://localhost:3001';

  return {
    provider,
    publicAppUrl,
    webhookBaseUrl: process.env.PAYMENT_WEBHOOK_BASE_URL ?? publicAppUrl,
    mockWebhookSecret: process.env.MOCK_WEBHOOK_SECRET ?? 'dev-mock-webhook-secret',
  };
}

/** Whether online acquiring is switched on for this deployment. */
export function isOnlinePaymentEnabled(config?: PaymentProviderConfig): boolean {
  return (config ?? loadPaymentProviderConfig()).provider !== 'none';
}

export function createPaymentProvider(config?: PaymentProviderConfig): PaymentProvider {
  const cfg = config ?? loadPaymentProviderConfig();

  switch (cfg.provider) {
    case 'none':
      throw new Error('Online payments are disabled (PAYMENT_PROVIDER=none)');
    case 'mock': {
      const mock = new MockPaymentProvider(cfg.publicAppUrl, cfg.mockWebhookSecret);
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
