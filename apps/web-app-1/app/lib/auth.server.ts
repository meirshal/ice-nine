import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';

/**
 * Identity extracted from a verified CF Access JWT.
 *
 * Mirrors the payload shape. `custom` carries
 * whatever was mapped from the upstream IdP (Descope). When CF Access is
 * configured to emit groups, they surface as `custom.groups`.
 */
export interface CFAccessIdentity extends JWTPayload {
  email?: string;
  identity_nonce?: string;
  country?: string;
  custom?: {
    groups?: string[];
    [key: string]: unknown;
  };
}

interface AccessEnv {
  CF_ACCESS_TEAM: string;
  CF_ACCESS_AUD: string;
}

// JWKS clients are cached per team domain across requests within the same
// isolate. `createRemoteJWKSet` handles HTTP caching of the keys itself.
const jwksCache = new Map<string, JWTVerifyGetKey>();

function getJwks(teamDomain: string): JWTVerifyGetKey {
  let jwks = jwksCache.get(teamDomain);
  if (!jwks) {
    // timeoutDuration bounds a stalled JWKS fetch (otherwise the loader
    // hangs); cooldownDuration stops refetch stampedes after a failure.
    jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`), {
      timeoutDuration: 5_000,
      cooldownDuration: 10_000,
    }) as JWTVerifyGetKey;
    jwksCache.set(teamDomain, jwks);
  }
  return jwks;
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function extractToken(request: Request): string | null {
  const headerToken = request.headers.get('cf-access-jwt-assertion');
  if (headerToken) return headerToken;
  return parseCookie(request.headers.get('cookie'), 'CF_Authorization');
}

/**
 * Verify the CF Access JWT on `request` against the team JWKS. Returns the
 * verified identity, or `null` if no token / verification fails.
 *
 * Use this for routes that have optional auth (read a public page but personalize
 * if signed in). For required-auth routes, use `requireAccess()`.
 */
export async function getIdentity(
  request: Request,
  env: AccessEnv,
): Promise<CFAccessIdentity | null> {
  const token = extractToken(request);
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getJwks(env.CF_ACCESS_TEAM), {
      issuer: env.CF_ACCESS_TEAM,
      audience: env.CF_ACCESS_AUD,
    });
    return payload as CFAccessIdentity;
  } catch {
    return null;
  }
}

/**
 * Verify the CF Access JWT on `request`. Throws a 401 `Response` if the token
 * is missing or invalid — React Router will surface that to the nearest error
 * boundary. Returns the identity on success.
 */
export async function requireAccess(
  request: Request,
  env: AccessEnv,
): Promise<CFAccessIdentity> {
  const token = extractToken(request);
  if (!token) {
    throw new Response('Unauthorized: missing CF Access JWT', { status: 401 });
  }
  try {
    const { payload } = await jwtVerify(token, getJwks(env.CF_ACCESS_TEAM), {
      issuer: env.CF_ACCESS_TEAM,
      audience: env.CF_ACCESS_AUD,
    });
    return payload as CFAccessIdentity;
  } catch (err) {
    throw new Response(
      `Unauthorized: ${err instanceof Error ? err.message : 'invalid token'}`,
      { status: 401 },
    );
  }
}

/**
 * Test-only override hook: lets a vitest test inject a fake JWKS resolver
 * without going over the network. Returns a disposer that restores the cache.
 */
export function __setJwksForTesting(
  teamDomain: string,
  jwks: JWTVerifyGetKey,
): () => void {
  const prev = jwksCache.get(teamDomain);
  jwksCache.set(teamDomain, jwks);
  return () => {
    if (prev) jwksCache.set(teamDomain, prev);
    else jwksCache.delete(teamDomain);
  };
}
