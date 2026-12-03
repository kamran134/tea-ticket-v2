export type PaymentCurrency = 'AZN';

export type ProviderPaymentStatus =
  | 'CREATED'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface CreatePaymentInput {
  orderId: string;
  amount: string;
  currency: PaymentCurrency;
  description: string;
  returnUrl: string;
  webhookUrl: string;
}

export interface CreatePaymentResult {
  providerPaymentId: string;
  redirectUrl: string;
  status: ProviderPaymentStatus;
}

export interface ProviderPaymentState {
  providerPaymentId: string;
  orderId: string;
  amount: string;
  currency: PaymentCurrency;
  status: ProviderPaymentStatus;
  /** When the payment was captured (provider clock, ISO 8601); null until it succeeds. */
  paidAt: string | null;
  failureCode: string | null;
  /**
   * Sum of refunds the provider has actually executed (N.NNNN), or null if the
   * provider cannot report it. Used to settle a refund whose outcome we never
   * received (timeout, dropped connection).
   */
  refundedAmount: string | null;
}

/**
 * The provider answered and definitely did not move the money (business error,
 * decline code). Any other error from refundPayment() means the outcome is
 * unknown: the bank may have executed the refund even though we got no answer.
 */
export class RefundDeclinedError extends Error {
  constructor(message: string, readonly providerCode: string | null = null) {
    super(message);
    this.name = 'RefundDeclinedError';
  }
}

export interface RefundPaymentResult {
  approvalCode: string | null;
  pmoResultCode: string | null;
}

export interface WebhookEvent {
  providerEventId: string;
  providerPaymentId: string;
  orderId: string;
  amount: string;
  currency: PaymentCurrency;
  status: ProviderPaymentStatus;
  paidAt: string | null;
  failureCode: string | null;
  rawPayload: unknown;
}

export const ACTIVE_PAYMENT_STATUSES = ['CREATED', 'PROCESSING'] as const;
export const TERMINAL_PAYMENT_STATUSES = [
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'REQUIRES_REVIEW',
] as const;
