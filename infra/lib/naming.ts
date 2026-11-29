/**
 * Naming conventions used by all stacks.
 *
 * Reserved: keep names <= 63 chars (Cloudflare KV/R2 name limit).
 */

export const PROJECT_PREFIX = 'ice-nine';

export type Env = 'dev' | 'staging' | 'prod';

/**
 * Compose a Cloudflare resource name as `<prefix>-<kind>-<env>[-<suffix>]`.
 *
 * @example
 *   cfName('dev', 'uploads')           => 'ice-nine-uploads-dev'
 *   cfName('prod', 'work', 'dlq')      => 'ice-nine-work-prod-dlq'
 */
export function cfName(env: string, kind: string, suffix?: string): string {
  const parts = [PROJECT_PREFIX, kind, env];
  if (suffix) parts.push(suffix);
  return parts.join('-');
}

/**
 * Compose a per-preview-PR resource name: `<prefix>-preview-<slug>-<kind>[-<suffix>]`.
 */
export function previewName(slug: string, kind: string, suffix?: string): string {
  const parts = [PROJECT_PREFIX, 'preview', slug, kind];
  if (suffix) parts.push(suffix);
  return parts.join('-');
}

/**
 * Hostname helpers. Production drops the env subdomain; non-prod includes it.
 */
export function envHostname(env: string, sub: string, apex: string): string {
  return env === 'prod' ? `${sub}.${apex}` : `${sub}-${env}.${apex}`;
}

/**
 * The "gateway" / root hostname per env. Prod: `app.<apex>`. Non-prod: `<env>.<apex>`.
 */
export function gatewayHostname(env: string, apex: string): string {
  return env === 'prod' ? `app.${apex}` : `${env}.${apex}`;
}

/**
 * Preview hostnames: `<sub>-<slug>.<apex>` (gateway uses bare `<slug>.<apex>`).
 */
export function previewHostname(slug: string, sub: string, apex: string): string {
  return `${sub}-${slug}.${apex}`;
}

export function previewGatewayHostname(slug: string, apex: string): string {
  return `${slug}.${apex}`;
}
