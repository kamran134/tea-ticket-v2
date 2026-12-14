import { resolvePublicFrontendUrl } from '../email/config';

/** Released 2026-07-29. Meta keeps a version alive for about two years. */
const DEFAULT_GRAPH_API_VERSION = 'v26.0';

export interface MetaConversionsConfig {
  pixelId: string;
  accessToken: string;
  apiVersion: string;
  /** Routes events to Events Manager → Test Events instead of the real statistics. */
  testEventCode: string | null;
  publicFrontendUrl: string;
}

/** Null means off: nothing about the buyer's browser is stored and nothing is sent. */
export function loadMetaConversionsConfig(env: NodeJS.ProcessEnv = process.env): MetaConversionsConfig | null {
  const pixelId = env.META_PIXEL_ID?.trim() ?? '';
  const accessToken = env.META_CAPI_ACCESS_TOKEN?.trim() ?? '';
  if (!pixelId && !accessToken) return null;
  if (!/^\d+$/.test(pixelId) || !accessToken) {
    // Analytics must not keep the shop from starting.
    console.warn('[meta] Conversions API is off: set both META_PIXEL_ID (digits) and META_CAPI_ACCESS_TOKEN');
    return null;
  }
  return {
    pixelId,
    accessToken,
    apiVersion: env.META_GRAPH_API_VERSION?.trim() || DEFAULT_GRAPH_API_VERSION,
    testEventCode: env.META_TEST_EVENT_CODE?.trim() || null,
    publicFrontendUrl: resolvePublicFrontendUrl(env),
  };
}
