import type { PaymentProvider } from './payment-provider';
import { assertAmountFormat, assertCurrency, formatAmount, sumAmounts } from './decimal';
import { RefundDeclinedError } from './types';
import type {
  CreatePaymentInput,
  CreatePaymentResult,
  ProviderPaymentState,
  ProviderPaymentStatus,
  RefundPaymentResult,
} from './types';
import { describePmoResultCode, isPmoApproval, isPmoPending } from './pmo-decline-codes';

/**
 * Adapter for Kapital Bank's TXPG e-commerce gateway (Birbank retail brand).
 * Docs:
 *   - https://pg.kapitalbank.az/docs (the original SPA)
 *   - https://brawny-airport-7ca.notion.site/Kapital-bank-E-commerce-API-Documentation-6dd6a228c40644e3bef034bca7845e3c
 *     (fuller English copy; the order-status, error-code and PmoDecline tables
 *     are filled in here where the SPA shipped them empty)
 * Basic Auth, no webhooks — status is always confirmed by polling
 * GET /order/{id}, never trusted from the HPP browser redirect.
 */

export type KapitalOrderType = 'Order_SMS' | 'Order_DMS';

export interface KapitalConfig {
  /** Without a trailing slash, e.g. https://txpgtst.kapitalbank.az/api */
  apiBaseUrl: string;
  username: string;
  password: string;
  orderType: KapitalOrderType;
  language: string;
  timeoutMs: number;
  /**
   * UTC offset of the gateway's timestamps (createTime, regTime, finishTime), which
   * carry no zone. The test gateway answers in UTC; kept configurable in case the
   * production gateway turns out to use Baku time.
   */
  timeOffset: string;
}

/** Subset of the documented `errorDetails` object of an error response. */
export interface KapitalErrorDetails {
  declineReason?: string;
  pmoResultCode?: string;
  pmoDeclineDesc?: string;
}

export class KapitalApiError extends Error {
  constructor(
    readonly errorCode: string,
    readonly errorDescription: string,
    readonly httpStatus: number,
    readonly errorDetails: KapitalErrorDetails | null = null,
  ) {
    const reason = errorDetails?.declineReason ? ` [${errorDetails.declineReason}]` : '';
    super(`Kapital API error ${errorCode} (HTTP ${httpStatus}): ${errorDescription}${reason}`);
    this.name = 'KapitalApiError';
  }
}

interface KapitalOrderCreateResponse {
  order?: {
    id: number | string;
    hppUrl: string;
    password: string;
    status: string;
    secret?: string;
  };
}

interface KapitalOrderTran {
  pmoResultCode?: string;
  type?: string;
  description?: string;
  regTime?: string;
  amount?: number | string;
  isReversal?: boolean;
}

interface KapitalOrderDetailResponse {
  order: {
    id: number | string;
    status: string;
    amount: number | string;
    currency: string;
    finishTime?: string | null;
    createTime?: string;
    trans?: KapitalOrderTran[];
  };
}

interface KapitalErrorBody {
  errorCode?: string;
  errorDescription?: string;
  errorDetails?: KapitalErrorDetails;
}

interface KapitalExecTranResponse {
  tran?: {
    approvalCode?: string;
    pmoResultCode?: string;
  };
}

export class KapitalProvider implements PaymentProvider {
  readonly name = 'kapital';
  readonly supportsWebhooks = false;
  // The gateway closes the hosted page 10 minutes after the order is created
  // (consumerTo = 600 s; observed: abandoned orders turn Expired after 10 min).
  readonly sessionLifetimeMs = 10 * 60_000;

  private readonly authHeader: string;

  constructor(private readonly config: KapitalConfig) {
    this.authHeader = `Basic ${Buffer.from(`${config.username}:${config.password}`).toString('base64')}`;
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    assertCurrency(input.currency);
    assertAmountFormat(input.amount);

    const json = await this.request<KapitalOrderCreateResponse>('POST', '/order', {
      order: {
        typeRid: this.config.orderType,
        amount: input.amount,
        currency: input.currency,
        language: this.config.language,
        title: 'Bir Manat Band',
        description: input.description,
        hppRedirectUrl: input.returnUrl,
      },
    });

    const order = json.order;
    if (!order?.id || !order.hppUrl || !order.password) {
      throw new Error('Kapital create-order response is missing id, hppUrl or password');
    }

    return {
      providerPaymentId: String(order.id),
      // order.password is the auth token for the hosted payment page — never log this URL whole.
      redirectUrl: `${this.hppBase(order.hppUrl)}?id=${order.id}&password=${encodeURIComponent(order.password)}`,
      status: this.mapStatus(order.status),
    };
  }

  // Kapital TXPG has no webhooks: intentionally not implemented. Status is
  // confirmed exclusively via getPaymentStatus() — see PaymentProvider.supportsWebhooks.

  async getPaymentStatus(providerPaymentId: string): Promise<ProviderPaymentState> {
    const json = await this.request<KapitalOrderDetailResponse>(
      'GET',
      `/order/${encodeURIComponent(providerPaymentId)}?tranDetailLevel=2&orderDetailLevel=2`,
    );

    const order = json.order;
    assertCurrency(order.currency);
    const status = this.mapStatus(order.status);

    return {
      providerPaymentId: String(order.id),
      orderId: '', // Kapital doesn't store our order id — matched by providerPaymentId only.
      amount: formatAmount(order.amount),
      currency: 'AZN',
      status,
      paidAt: status === 'SUCCEEDED' ? this.extractPaidAt(order) : null,
      failureCode: status === 'SUCCEEDED' ? null : this.extractFailureCode(order),
      refundedAmount: this.sumApprovedRefunds(order),
    };
  }

  /**
   * Refund captured funds on an Order_SMS payment. A group checkout is refunded
   * ticket by ticket by passing a smaller `amount` — the same call, not a
   * different operation.
   *
   * Docs, "Execute Transaction" / "Refund" (Geri Ödəniş):
   *   POST /order/{id}/exec-tran
   *   { "tran": { "phase": "Single", "type": "Refund", "amount": "..." } }
   *   https://pg.kapitalbank.az/docs
   *   https://brawny-airport-7ca.notion.site/Kapital-bank-E-commerce-API-Documentation-6dd6a228c40644e3bef034bca7845e3c
   *
   * voidKind Full/Partial is a reversal of an authorisation (Order_DMS / preauth),
   * and the partial form is documented as one-shot. We capture immediately
   * (KAPITAL_ORDER_TYPE=Order_SMS, TZ-KAPITAL-TXPG.md A9), so the documented
   * refund is `type: "Refund"`. The bank accepts further Refund calls until the
   * refunded total equals the order; only then does order.status become Refunded.
   *
   * Amount stays N.NNNN. Create-order was verified to accept that shape
   * (TZ A2.5); this uses the same amount field. Auth is the terminal Basic
   * header, same as GET /order/{id} — the order password is not sent.
   */
  async refundPayment(providerPaymentId: string, amount: string): Promise<RefundPaymentResult> {
    assertAmountFormat(amount);

    let json: KapitalExecTranResponse;
    try {
      json = await this.request<KapitalExecTranResponse>(
        'POST',
        `/order/${encodeURIComponent(providerPaymentId)}/exec-tran`,
        { tran: { phase: 'Single', type: 'Refund', amount } },
      );
    } catch (err) {
      // A business error (4xx with errorCode, e.g. InvalidOrderState, PmoDecline) is
      // the bank's definite "no". Timeouts, network failures and 5xx leave the outcome
      // unknown and are rethrown as-is so the caller keeps the refund pending.
      if (
        err instanceof KapitalApiError &&
        err.httpStatus >= 400 &&
        err.httpStatus < 500 &&
        !(err.errorDetails?.pmoResultCode && isPmoPending(err.errorDetails.pmoResultCode))
      ) {
        throw new RefundDeclinedError(err.message, err.errorDetails?.pmoResultCode ?? err.errorCode);
      }
      throw err;
    }

    const tran = json.tran;
    const code = tran?.pmoResultCode;
    // A missing code on HTTP 200 (no errorCode — request() already rejected those) is
    // still a completed call: rejecting it here would let the operator retry and refund
    // twice. '2' Approved Partial is the expected code for a partial amount.
    if (code && !isPmoApproval(code)) {
      const description = describePmoResultCode(code);
      if (isPmoPending(code) || description === null) {
        // Postponed or undocumented: the money may still move — not a decline.
        throw new Error(`Kapital refund of order ${providerPaymentId} has unknown outcome, pmoResultCode ${code}`);
      }
      throw new RefundDeclinedError(`Kapital declined the refund: ${code} ${description}`, code);
    }

    return {
      approvalCode: tran?.approvalCode ?? null,
      pmoResultCode: code ?? null,
    };
  }

  /**
   * The docs show the redirect as `{{order.hppUrl}}/flex?id=...`, but the API actually
   * returns hppUrl with /flex already on it ("https://txpgtst.kapitalbank.az/flex").
   * Following the docs literally yields /flex/flex, which the gateway answers with
   * "not found" — verified against the live sandbox. Tolerate both shapes so this keeps
   * working whichever way the bank reconciles its docs with its API.
   */
  private hppBase(hppUrl: string): string {
    const trimmed = hppUrl.replace(/\/$/, '');
    return trimmed.endsWith('/flex') ? trimmed : `${trimmed}/flex`;
  }

  /**
   * The order-status table is now published (see the Notion docs link on the class
   * docblock); the values below are transcribed from it. An unknown status still
   * throws rather than guessing FAILED: silently mapping a paid order to FAILED
   * would cancel a real booking, and the cost of the two mistakes is not symmetric.
   *
   * Caveat: the docs table prints human-readable descriptions ("Fully paid",
   * "Being prepared"), not the literal enum values. The literals below come from
   * live API responses where we have them and are inferred as PascalCase otherwise.
   */
  private mapStatus(status: string): ProviderPaymentStatus {
    switch (status) {
      case 'Preparing':
        return 'CREATED';
      case 'FullyPaid':
      case 'Closed': // order closed after payment
      case 'PartPaid':
      case 'Refunded':
        // A partial refund turns the order PartPaid (observed on the test gateway and
        // confirmed by the bank for production),
        // a full one Refunded. Either way the customer did pay, so our payment row
        // stays SUCCEEDED: invalidated tickets are Ticket.status REFUNDED, and a
        // later poll must not reopen or cancel the payment.
        return 'SUCCEEDED';
      case 'Declined':
      case 'Rejected':
        return 'FAILED';
      // Accept both spellings: the API example uses one, the docs table prints
      // the other, and we have never seen the literal live.
      case 'Canceled':
      case 'Cancelled':
      case 'Refused': // consumer declined to pay on the hosted page (the Cancel order button)
      case 'Voided': // authorised amount reduced to zero by a full reversal
        return 'CANCELLED';
      case 'Expired':
        return 'EXPIRED';
      // 'Authorized', 'PartiallyPaid' and 'Funded' are documented, but only
      // reachable on order types we do not use (Order_DMS preauthorisation and
      // DualStep transfers). If KAPITAL_ORDER_TYPE is ever switched to Order_DMS
      // these need real handling together with the Clearing call — see
      // TZ-KAPITAL-TXPG.md A9. Until then, failing loudly is the intended behaviour.
      default:
        throw new Error(`Unknown Kapital order status: ${status}`);
    }
  }

  /**
   * The gateway's timestamps look like "YYYY-MM-DD HH:mm:ss" with no zone. The test
   * gateway answers in UTC, production in Baku time; see defaultTimeOffset and
   * KAPITAL_TIME_OFFSET.
   */
  private gatewayTimeToIso(value: string | null | undefined): string | null {
    if (!value) return null;
    const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(value);
    if (!match) return null;
    const parsed = new Date(`${match[1]}T${match[2]}${this.config.timeOffset}`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  /**
   * When the money was captured: regTime of the last approved Purchase. A FullyPaid
   * order has no finishTime at all, so falling back to "now" would record the time of
   * our poll — which can be minutes after a payment made inside the booking hold.
   */
  private extractPaidAt(order: KapitalOrderDetailResponse['order']): string | null {
    const purchases = (order.trans ?? []).filter(
      t => t.type === 'Purchase' && !t.isReversal && t.pmoResultCode !== undefined && isPmoApproval(t.pmoResultCode),
    );
    const last = purchases[purchases.length - 1];
    return this.gatewayTimeToIso(last?.regTime) ?? this.gatewayTimeToIso(order.finishTime);
  }

  /** Sum of approved Refund transactions — what the bank has actually returned. */
  private sumApprovedRefunds(order: KapitalOrderDetailResponse['order']): string {
    const approved = (order.trans ?? []).filter(
      t => t.type === 'Refund' && !t.isReversal && t.amount !== undefined
        && t.pmoResultCode !== undefined && isPmoApproval(t.pmoResultCode),
    );
    return sumAmounts(approved.map(t => t.amount as number | string));
  }

  /**
   * There is still no documented failure-code field on the order itself, so we read the
   * last transaction's pmoResultCode. The PmoDecline code table is now published (see
   * pmo-decline-codes.ts), so the meaning of each code is known — including that '2'
   * ("Approved Partial") and '3' ("Approved Purchase Only") are approvals too, which the
   * old `=== '1'` check misreported as failures.
   *
   * Returns the machine-readable `pmo:<code>` shape; it is persisted in
   * Payment.failureCode and existing rows already use it, so the format is fixed. An
   * unknown code is still surfaced as `pmo:<code>` rather than swallowed.
   */
  private extractFailureCode(order: KapitalOrderDetailResponse['order']): string | null {
    const trans = order.trans;
    if (!trans || trans.length === 0) return null;
    const last = trans[trans.length - 1];
    const code = last.pmoResultCode;
    if (!code || isPmoApproval(code)) return null;
    if (describePmoResultCode(code) === null) {
      // Not in the published PmoDecline table — still surface it, never swallow it.
      console.warn(`[kapital] undocumented pmoResultCode on order ${order.id}: ${code}`);
    }
    return `pmo:${code}`;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.config.apiBaseUrl}${path}`, {
      method,
      headers: {
        Authorization: this.authHeader,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new KapitalApiError('InvalidResponse', `HTTP ${res.status}: response was not JSON`, res.status);
    }

    const errorBody = json as KapitalErrorBody;
    // errorCode is checked before res.ok: Kapital returns business errors as both
    // HTTP 400 (e.g. bad credentials, bad currency) and HTTP 404 (e.g. unknown order id).
    if (errorBody?.errorCode) {
      throw new KapitalApiError(
        errorBody.errorCode,
        errorBody.errorDescription ?? '',
        res.status,
        pickErrorDetails(errorBody.errorDetails),
      );
    }
    if (!res.ok) {
      throw new KapitalApiError('HttpError', `HTTP ${res.status}`, res.status);
    }

    return json as T;
  }
}

const TEST_GATEWAY_HOST = 'txpgtst.kapitalbank.az';

/**
 * Zone of the gateway's zoneless timestamps when KAPITAL_TIME_OFFSET is not set.
 * The test gateway answers in UTC (verified against wall-clock payments); the bank
 * confirmed in writing (2026-12) that the production gateway uses acquirer time,
 * i.e. Baku (UTC+4). Guessing UTC on production would push every paidAt 4 hours
 * into the future and flag each payment as made after its booking hold expired.
 */
function defaultTimeOffset(apiBaseUrl: string): string {
  let host: string;
  try {
    host = new URL(apiBaseUrl).hostname;
  } catch {
    throw new Error(`KAPITAL_API_BASE_URL is not a valid URL: ${apiBaseUrl}`);
  }
  return host === TEST_GATEWAY_HOST ? '+00:00' : '+04:00';
}

export function loadKapitalConfig(): KapitalConfig {
  const apiBaseUrl = process.env.KAPITAL_API_BASE_URL?.replace(/\/$/, '');
  const username = process.env.KAPITAL_USERNAME;
  const password = process.env.KAPITAL_PASSWORD;

  if (!apiBaseUrl || !username || !password) {
    throw new Error(
      'Kapital provider requires KAPITAL_API_BASE_URL, KAPITAL_USERNAME, KAPITAL_PASSWORD',
    );
  }

  const orderTypeRaw = process.env.KAPITAL_ORDER_TYPE ?? 'Order_SMS';
  if (orderTypeRaw !== 'Order_SMS' && orderTypeRaw !== 'Order_DMS') {
    throw new Error(`Unknown KAPITAL_ORDER_TYPE: ${orderTypeRaw}`);
  }

  const timeoutRaw = process.env.KAPITAL_TIMEOUT_MS;
  const timeoutParsed = timeoutRaw ? Number.parseInt(timeoutRaw, 10) : NaN;
  const timeoutMs = Number.isFinite(timeoutParsed) && timeoutParsed > 0 ? timeoutParsed : 15000;

  const timeOffset = process.env.KAPITAL_TIME_OFFSET?.trim() || defaultTimeOffset(apiBaseUrl);
  if (!/^[+-]\d{2}:\d{2}$/.test(timeOffset)) {
    throw new Error(`KAPITAL_TIME_OFFSET must look like +00:00 or +04:00, got: ${timeOffset}`);
  }

  return {
    apiBaseUrl,
    username,
    password,
    orderType: orderTypeRaw,
    language: process.env.KAPITAL_LANGUAGE ?? 'az',
    timeoutMs,
    timeOffset,
  };
}

/** Keep only the documented, non-secret fields of errorDetails for logs and errors. */
function pickErrorDetails(details: KapitalErrorDetails | undefined): KapitalErrorDetails | null {
  if (!details || typeof details !== 'object') return null;
  const picked: KapitalErrorDetails = {};
  if (typeof details.declineReason === 'string') picked.declineReason = details.declineReason;
  if (typeof details.pmoResultCode === 'string') picked.pmoResultCode = details.pmoResultCode;
  if (typeof details.pmoDeclineDesc === 'string') picked.pmoDeclineDesc = details.pmoDeclineDesc;
  return Object.keys(picked).length > 0 ? picked : null;
}
