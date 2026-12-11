export interface EmailConfig {
  enabled: boolean;
  apiKey: string;
  webhookSecret: string;
  from: string;
  replyTo: string;
  maxAttempts: number;
  publicFrontendUrl: string;
}

/** Public site origin for links to ticket pages (emails, PDF tickets), without a trailing slash. */
export function resolvePublicFrontendUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.PUBLIC_FRONTEND_URL ?? env.PUBLIC_APP_URL ?? 'http://localhost:5173';
  return url.replace(/\/$/, '');
}

/** Support address buyers write to: reply-to of ticket emails, printed on PDF tickets. */
export function resolveSupportEmail(env: NodeJS.ProcessEnv = process.env): string {
  return env.EMAIL_REPLY_TO ?? 'support@birmanat.band';
}

export function loadEmailConfig(env: NodeJS.ProcessEnv = process.env): EmailConfig {
  const enabled = (env.EMAIL_ENABLED ?? 'false').toLowerCase() === 'true';
  const apiKey = env.RESEND_API_KEY ?? '';
  const from = env.EMAIL_FROM ?? '';
  const replyTo = resolveSupportEmail(env);
  const webhookSecret = env.RESEND_WEBHOOK_SECRET ?? '';
  const maxAttemptsRaw = env.EMAIL_MAX_ATTEMPTS ? Number.parseInt(env.EMAIL_MAX_ATTEMPTS, 10) : 5;
  const maxAttempts = Number.isFinite(maxAttemptsRaw) && maxAttemptsRaw > 0 ? maxAttemptsRaw : 5;

  if (enabled) {
    if (!apiKey) {
      throw new Error('EMAIL_ENABLED=true requires RESEND_API_KEY');
    }
    if (!from) {
      throw new Error('EMAIL_ENABLED=true requires EMAIL_FROM');
    }
  }

  return {
    enabled,
    apiKey,
    webhookSecret,
    from,
    replyTo,
    maxAttempts,
    publicFrontendUrl: resolvePublicFrontendUrl(env),
  };
}
