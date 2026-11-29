/**
 * CF Access JWT verification — generic, app-agnostic half of what used to
 * live at `apps/agent-1/src/lib/access.ts`. Extracted into the shared
 * feedback-runtime package because both `registerArchiveObserver`
 * and `createEvalRunWorkflow`'s HTTP route gate need it, and every agent app
 * cloned from agent-1 needs it too. The app-specific bits — deriving a
 * principal key from `sub` and binding a chat DO instance id to it —
 * stay in the app (see `apps/agent-1/src/lib/access.ts`, which re-exports
 * `verifyAccess` from here).
 */
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

export interface AccessEnv {
  CF_ACCESS_TEAM: string;
  CF_ACCESS_AUD: string;
}

// Per-isolate JWKS cache, keyed by team domain. `createRemoteJWKSet` also does
// its own HTTP-level key caching.
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getJwks(teamDomain: string) {
  let jwks = jwksCache.get(teamDomain);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    jwksCache.set(teamDomain, jwks);
  }
  return jwks;
}

function teamDomainUrl(team: string): string {
  // Accept any of the forms this value arrives in:
  //  - a full URL           ("https://my-team.cloudflareaccess.com")
  //  - a bare host           ("my-team.cloudflareaccess.com")  ← Pulumi
  //     `{{TEAM_DOMAIN}}` output; the preview/env stacks export
  //     `${team}.cloudflareaccess.com`
  //  - a bare team slug      ("my-team")                        ← unit tests /
  //     the dev placeholder
  //
  // The CF Access token's `iss` is always `https://<team>.cloudflareaccess.com`,
  // so a bare host must NOT get `.cloudflareaccess.com` appended again (that
  // double-suffix — `<team>.cloudflareaccess.com.cloudflareaccess.com` — was
  // the Regression: it broke the issuer + JWKS URL so every real
  // forwarded token was rejected with a 401, even for the legitimate caller).
  const trimmed = team.replace(/\/$/, '');
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  if (trimmed.includes('.')) {
    // Already a hostname (contains a dot) — just add the scheme.
    return `https://${trimmed}`;
  }
  return `https://${trimmed}.cloudflareaccess.com`;
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

/** Read the CF Access token from the standard header or the browser cookie. */
export function extractToken(request: Request): string | null {
  const headerToken = request.headers.get('cf-access-jwt-assertion');
  if (headerToken) return headerToken;
  return parseCookie(request.headers.get('cookie'), 'CF_Authorization');
}

/**
 * Verify the CF Access JWT on `request`. Returns the verified payload, or
 * `null` when the token is missing / invalid. Callers turn `null` into a 401.
 */
export async function verifyAccess(
  request: Request,
  env: AccessEnv,
): Promise<JWTPayload | null> {
  const token = extractToken(request);
  if (!token) return null;
  const teamDomain = teamDomainUrl(env.CF_ACCESS_TEAM);
  try {
    const { payload } = await jwtVerify(token, getJwks(teamDomain), {
      issuer: teamDomain,
      audience: env.CF_ACCESS_AUD,
    });
    return payload;
  } catch {
    return null;
  }
}

/**
 * Header carrying the shared internal-trigger token. Only Workers that hold
 * the `INTERNAL_TRIGGER_TOKEN` secret send it (worker-app-1's cron relay);
 * the public front door (web-app-1) strips it from every inbound request
 * before proxying, so it can never be supplied from outside.
 */
export const INTERNAL_TOKEN_HEADER = 'x-internal-token';

/**
 * True when `request` carries the internal-trigger token and it matches
 * `expected`. Always false when no token is configured — an unset secret
 * must never turn into "anyone may call". Constant-time comparison.
 */
export function verifyInternalToken(request: Request, expected: string | undefined): boolean {
  if (!expected) return false;
  const given = request.headers.get(INTERNAL_TOKEN_HEADER);
  if (!given) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
