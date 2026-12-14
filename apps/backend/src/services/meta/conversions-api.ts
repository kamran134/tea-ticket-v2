import type { MetaConversionsConfig } from './config';

const REQUEST_TIMEOUT_MS = 10_000;

/** Graph API codes that ask to slow down; they may come with a 4xx status. */
const THROTTLING_CODES = new Set([4, 17, 341, 613, 80004]);

export interface MetaPurchaseEvent {
  event_name: 'Purchase';
  event_time: number;
  /** Equals the browser pixel's event id, so Meta counts the sale once. */
  event_id: string;
  action_source: 'website';
  event_source_url: string;
  user_data: {
    client_ip_address?: string;
    client_user_agent?: string;
    fbp?: string;
    fbc?: string;
  };
  custom_data: {
    currency: string;
    value: number;
    content_type: 'product';
    content_ids: string[];
    num_items: number;
  };
}

export type MetaEventSender = (event: MetaPurchaseEvent) => Promise<void>;

/** `code` is safe to log and store: Meta's error text may quote the access token. */
export class MetaConversionError extends Error {
  constructor(
    readonly code: string,
    readonly permanent: boolean,
  ) {
    super(code);
    this.name = 'MetaConversionError';
  }
}

export function createMetaEventSender(config: MetaConversionsConfig): MetaEventSender {
  const url = `https://graph.facebook.com/${config.apiVersion}/${config.pixelId}/events`;

  return async event => {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: [event],
          access_token: config.accessToken,
          ...(config.testEventCode && { test_event_code: config.testEventCode }),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new MetaConversionError('NETWORK', false);
    }
    if (res.ok) return;

    const body = (await res.json().catch(() => null)) as
      { error?: { code?: number; is_transient?: boolean } } | null;
    const graphCode = body?.error?.code;
    const temporary = res.status >= 500
      || res.status === 429
      || body?.error?.is_transient === true
      || (graphCode !== undefined && THROTTLING_CODES.has(graphCode));
    throw new MetaConversionError(`HTTP_${res.status}_CODE_${graphCode ?? 'NONE'}`, !temporary);
  };
}
