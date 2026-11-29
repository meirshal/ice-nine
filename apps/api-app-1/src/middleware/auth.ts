/**
 * Cloudflare Access JWT verification middleware.
 *
 * In the CF stack, all hostnames protected by an Access Application receive a
 * verified user identity via the `Cf-Access-Jwt-Assertion` header (or
 * `CF_Authorization` cookie for browser navigation). This middleware:
 *
 *  1. Reads the token from header or cookie.
 *  2. Verifies the signature against the team's JWKS at
 *     `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`.
 *  3. Validates the audience (`POLICY_AUD`) matches this app's Access
 *     Application AUD tag (every Application has its own).
 *  4. Sets `c.set('user', { sub, email, groups })`.
 *
 * The JWKS instance is cached per Worker isolate (`createRemoteJWKSet`
 * handles its own caching internally too) to avoid per-request fetches.
 *
 */

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv, CFAccessIdentity } from '../env';

// Per-isolate JWKS cache, keyed by team domain.
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getJWKS(teamDomain: string) {
  let jwks = jwksCache.get(teamDomain);
  if (!jwks) {
    // timeoutDuration bounds a stalled JWKS fetch (otherwise the request
    // hangs until the Workers hang detector fires); cooldownDuration stops
    // refetch stampedes after a failure.
    jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`), {
      timeoutDuration: 5_000,
      cooldownDuration: 10_000,
    });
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

function teamDomainUrl(team: string): string {
  // Accept either a bare team slug ("my-team") or the full URL.
  if (team.startsWith('http://') || team.startsWith('https://')) {
    return team.replace(/\/$/, '');
  }
  return `https://${team}.cloudflareaccess.com`;
}

function extractGroups(payload: JWTPayload): string[] {
  const custom = (payload as { custom?: Record<string, unknown> }).custom;
  if (!custom) return [];
  const groups = custom.groups;
  if (Array.isArray(groups)) {
    return groups.filter((g): g is string => typeof g === 'string');
  }
  return [];
}

export function authMiddleware() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const token =
      c.req.header('cf-access-jwt-assertion') ??
      parseCookie(c.req.header('cookie') ?? null, 'CF_Authorization');

    if (!token) {
      throw new HTTPException(401, { message: 'missing cf access jwt' });
    }

    const teamDomain = teamDomainUrl(c.env.CF_ACCESS_TEAM);

    try {
      const { payload } = await jwtVerify(token, getJWKS(teamDomain), {
        issuer: teamDomain,
        audience: c.env.CF_ACCESS_AUD,
      });

      const sub = typeof payload.sub === 'string' ? payload.sub : '';
      const email =
        typeof (payload as { email?: unknown }).email === 'string'
          ? ((payload as { email: string }).email)
          : '';

      const identity: CFAccessIdentity = {
        sub,
        email,
        groups: extractGroups(payload),
        raw: payload as Record<string, unknown>,
      };

      c.set('user', identity);
      await next();
    } catch (err) {
      if (err instanceof HTTPException) throw err;
      console.warn(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'warn',
          message: 'cf access jwt verification failed',
          data: {
            requestId: c.get('requestId'),
            reason: err instanceof Error ? err.message : String(err),
          },
        }),
      );
      throw new HTTPException(401, { message: 'invalid or expired token' });
    }
  });
}
