/**
 * Unit tests for agent-1's CF Access gate helpers (`src/lib/access.ts`).
 *
 * Two layers:
 *   1. Pure helpers — `principalKeyFromSub` / `instanceIdMatchesPrincipal` —
 *      the instance-id ↔ identity binding at the heart of the chat-ownership check.
 *   2. `verifyAccess` end-to-end with a LOCALLY-generated RS256 key (no
 *      network): a JWT signed with the matching key + correct iss/aud verifies;
 *      a missing token, a tampered token, and a wrong-audience token all fail.
 *
 * The remote JWKS fetch is stubbed by spying on `jose.createRemoteJWKSet` and
 * returning a resolver backed by our local public key, so nothing hits the
 * network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as jose from 'jose';
import {
  instanceIdMatchesPrincipal,
  principalKeyFromSub,
  verifyAccess,
} from '../src/lib/access';

const TEAM = 'test-team';
const TEAM_ISS = `https://${TEAM}.cloudflareaccess.com`;
const AUD = 'test-agent-1-aud';

const env = { CF_ACCESS_TEAM: TEAM, CF_ACCESS_AUD: AUD };

type KeyLike = Awaited<ReturnType<typeof jose.generateKeyPair>>['privateKey'];

async function makeKeypair() {
  const { publicKey, privateKey } = await jose.generateKeyPair('RS256');
  return { publicKey, privateKey };
}

async function signJwt(
  privateKey: KeyLike,
  claims: Record<string, unknown>,
  { aud = AUD, iss = TEAM_ISS }: { aud?: string; iss?: string } = {},
): Promise<string> {
  return new jose.SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
}

/** Point `verifyAccess`'s JWKS resolver at a local public key (no network). */
function stubJwks(publicKey: KeyLike) {
  vi.spyOn(jose, 'createRemoteJWKSet').mockReturnValue(
    (async () => publicKey) as unknown as ReturnType<
      typeof jose.createRemoteJWKSet
    >,
  );
}

function reqWithToken(token: string | null): Request {
  const headers: Record<string, string> = {};
  if (token) headers['cf-access-jwt-assertion'] = token;
  return new Request('http://internal/agent/agents/chat/x', { headers });
}

describe('principalKeyFromSub', () => {
  it('sanitizes to the URL-safe alphabet', () => {
    expect(principalKeyFromSub('user@example.com')).toBe('user_example_com');
    expect(principalKeyFromSub('abc-123_DEF')).toBe('abc_123_DEF');
  });

  it('is deterministic (matches web-app-1 derivation)', () => {
    expect(principalKeyFromSub('sub|abc')).toBe(principalKeyFromSub('sub|abc'));
  });

  it('falls back to "anonymous" for empty / missing sub', () => {
    expect(principalKeyFromSub('')).toBe('anonymous');
    expect(principalKeyFromSub('   ')).toBe('anonymous');
    expect(principalKeyFromSub(undefined)).toBe('anonymous');
    expect(principalKeyFromSub(null)).toBe('anonymous');
  });
});

describe('instanceIdMatchesPrincipal', () => {
  const key = principalKeyFromSub('alice-sub');

  it('accepts an instance id whose principal component matches', () => {
    expect(instanceIdMatchesPrincipal(`${key}__main`, key)).toBe(true);
    expect(instanceIdMatchesPrincipal(`${key}__project_x`, key)).toBe(true);
  });

  it('rejects a mismatched principal (cross-tenant IDOR)', () => {
    const attacker = principalKeyFromSub('mallory-sub');
    expect(instanceIdMatchesPrincipal(`${attacker}__main`, key)).toBe(false);
  });

  it('rejects ids with no slug separator or empty principal', () => {
    expect(instanceIdMatchesPrincipal(key, key)).toBe(false);
    expect(instanceIdMatchesPrincipal(`__main`, key)).toBe(false);
    expect(instanceIdMatchesPrincipal('', key)).toBe(false);
  });

  it('only splits on the FIRST separator (slug may contain __)', () => {
    expect(instanceIdMatchesPrincipal(`${key}__a__b`, key)).toBe(true);
  });
});

describe('verifyAccess', () => {
  afterEach(() => vi.restoreAllMocks());

  it('returns the payload for a valid JWT', async () => {
    const { publicKey, privateKey } = await makeKeypair();
    stubJwks(publicKey);
    const token = await signJwt(privateKey, { sub: 'cf-user-1' });
    const payload = await verifyAccess(reqWithToken(token), env);
    expect(payload?.sub).toBe('cf-user-1');
  });

  it('returns null when no token is present', async () => {
    const { publicKey } = await makeKeypair();
    stubJwks(publicKey);
    expect(await verifyAccess(reqWithToken(null), env)).toBeNull();
  });

  it('returns null for a garbage token', async () => {
    const { publicKey } = await makeKeypair();
    stubJwks(publicKey);
    expect(await verifyAccess(reqWithToken('not.a.jwt'), env)).toBeNull();
  });

  it('returns null when the audience does not match', async () => {
    const { publicKey, privateKey } = await makeKeypair();
    stubJwks(publicKey);
    const token = await signJwt(privateKey, { sub: 'cf-user-1' }, {
      aud: 'some-other-app',
    });
    expect(await verifyAccess(reqWithToken(token), env)).toBeNull();
  });

  it('returns null when signed by a different key', async () => {
    const { publicKey } = await makeKeypair(); // resolver returns THIS key
    const { privateKey: otherKey } = await makeKeypair(); // token signed with a DIFFERENT one
    stubJwks(publicKey);
    const token = await signJwt(otherKey, { sub: 'cf-user-1' });
    expect(await verifyAccess(reqWithToken(token), env)).toBeNull();
  });

  // Regression: in preview/staging/prod the Pulumi `{{TEAM_DOMAIN}}`
  // output is a FULL HOST (`<team>.cloudflareaccess.com`), not a bare slug.
  // The old `teamDomainUrl` appended `.cloudflareaccess.com` unconditionally,
  // so the resolved issuer became `<team>.cloudflareaccess.com.cloudflareaccess.com`
  // and the token's real `iss` (`https://<team>.cloudflareaccess.com`) failed
  // the issuer check → every legitimate forwarded token was rejected (401).
  // Use a fresh team per case: getJwks() caches the resolver per resolved team
  // domain across the isolate, so reusing TEAM would return an earlier test's
  // stubbed key.
  it('accepts a full-host CF_ACCESS_TEAM (Pulumi {{TEAM_DOMAIN}} form)', async () => {
    const { publicKey, privateKey } = await makeKeypair();
    stubJwks(publicKey);
    const team = 'host-form-team';
    const token = await signJwt(privateKey, { sub: 'cf-user-1' }, {
      iss: `https://${team}.cloudflareaccess.com`,
    });
    const hostEnv = {
      CF_ACCESS_TEAM: `${team}.cloudflareaccess.com`, // full host, no scheme
      CF_ACCESS_AUD: AUD,
    };
    const payload = await verifyAccess(reqWithToken(token), hostEnv);
    expect(payload?.sub).toBe('cf-user-1');
  });

  it('accepts a scheme-prefixed CF_ACCESS_TEAM (front-door template form)', async () => {
    const { publicKey, privateKey } = await makeKeypair();
    stubJwks(publicKey);
    const team = 'url-form-team';
    const iss = `https://${team}.cloudflareaccess.com`;
    const token = await signJwt(privateKey, { sub: 'cf-user-1' }, { iss });
    const urlEnv = { CF_ACCESS_TEAM: iss, CF_ACCESS_AUD: AUD };
    const payload = await verifyAccess(reqWithToken(token), urlEnv);
    expect(payload?.sub).toBe('cf-user-1');
  });
});
