import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadPaymentProviderConfig } from './factory';

describe('payment provider config', () => {
  const keys = ['PAYMENT_PROVIDER', 'TEST_MODE', 'MOCK_WEBHOOK_SECRET'];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of keys) saved[key] = process.env[key];
  });

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('refuses the mock bank outside TEST_MODE', () => {
    process.env.PAYMENT_PROVIDER = 'mock';
    process.env.MOCK_WEBHOOK_SECRET = 'secret';
    delete process.env.TEST_MODE;
    expect(() => loadPaymentProviderConfig()).toThrow(/TEST_MODE=true/);
    process.env.TEST_MODE = 'false';
    expect(() => loadPaymentProviderConfig()).toThrow(/TEST_MODE=true/);
  });

  it('refuses the mock bank without an explicit webhook secret', () => {
    process.env.PAYMENT_PROVIDER = 'mock';
    process.env.TEST_MODE = 'true';
    delete process.env.MOCK_WEBHOOK_SECRET;
    expect(() => loadPaymentProviderConfig()).toThrow(/MOCK_WEBHOOK_SECRET/);
    process.env.MOCK_WEBHOOK_SECRET = '  ';
    expect(() => loadPaymentProviderConfig()).toThrow(/MOCK_WEBHOOK_SECRET/);
  });

  it('allows the mock bank in TEST_MODE with a secret', () => {
    process.env.PAYMENT_PROVIDER = 'mock';
    process.env.TEST_MODE = 'true';
    process.env.MOCK_WEBHOOK_SECRET = 'secret';
    expect(loadPaymentProviderConfig()).toMatchObject({ provider: 'mock', mockWebhookSecret: 'secret' });
  });

  it('kapital needs neither TEST_MODE nor the mock secret', () => {
    process.env.PAYMENT_PROVIDER = 'kapital';
    delete process.env.TEST_MODE;
    delete process.env.MOCK_WEBHOOK_SECRET;
    const config = loadPaymentProviderConfig();
    expect(config.provider).toBe('kapital');
    expect(config.mockWebhookSecret).toBeUndefined();
  });
});
