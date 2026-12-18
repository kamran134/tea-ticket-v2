/**
 * Whether search engines may index this deployment. CI sets it explicitly per environment
 * (staging: false, production: true). There is no default: a missing or unexpected value
 * stops the server, so a forgotten variable can neither open nor close indexing by accident.
 */
export function loadSeoIndexingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.SEO_INDEXING_ENABLED?.trim();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const shown = raw === undefined ? 'not set' : JSON.stringify(raw);
  throw new Error(`SEO_INDEXING_ENABLED must be "true" or "false" (got ${shown})`);
}
