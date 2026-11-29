import { describe, it, expect, afterEach } from 'vitest';
import { SignJWT, generateKeyPair, exportJWK, type JWTVerifyGetKey } from 'jose';
import {
  requireAccess,
  getIdentity,
  __setJwksForTesting,
} from '../app/lib/auth.server';

const TEAM_DOMAIN = 'https://test.cloudflareaccess.com';
const AUD = 'test-aud';

async function buildSignedJwt(opts: {
  email?: string;
  groups?: string[];
  audience?: string;
  issuer?: string;
}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const publicJwk = await exportJWK(publicKey);
  publicJwk.alg = 'RS256';
  publicJwk.kid = 'test-kid';

  const jwks: JWTVerifyGetKey = async () => publicKey;
  const dispose = __setJwksForTesting(TEAM_DOMAIN, jwks);

  const payload: Record<string, unknown> = {};
  if (opts.email) payload.email = opts.email;
  if (opts.groups) payload.custom = { groups: opts.groups };

  const jwt = await new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: 'test-kid' })
    .setIssuer(opts.issuer ?? TEAM_DOMAIN)
    .setAudience(opts.audience ?? AUD)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(privateKey);

  return { jwt, dispose };
}

describe('requireAccess', () => {
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
  });

  it('throws a 401 Response when no JWT header is present', async () => {
    const request = new Request('https://app.example.com/protected');
    await expect(
      requireAccess(request, { CF_ACCESS_TEAM: TEAM_DOMAIN, CF_ACCESS_AUD: AUD }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('returns the verified identity when a valid JWT is presented', async () => {
    const built = await buildSignedJwt({
      email: 'alice@example.com',
      groups: ['app-users', 'admins'],
    });
    dispose = built.dispose;

    const request = new Request('https://app.example.com/protected', {
      headers: { 'Cf-Access-Jwt-Assertion': built.jwt },
    });
    const identity = await requireAccess(request, {
      CF_ACCESS_TEAM: TEAM_DOMAIN,
      CF_ACCESS_AUD: AUD,
    });
    expect(identity.email).toBe('alice@example.com');
    expect(identity.custom?.groups).toEqual(['app-users', 'admins']);
  });
});

describe('getIdentity', () => {
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
  });

  it('returns null when no JWT is present', async () => {
    const request = new Request('https://app.example.com/');
    const identity = await getIdentity(request, {
      CF_ACCESS_TEAM: TEAM_DOMAIN,
      CF_ACCESS_AUD: AUD,
    });
    expect(identity).toBeNull();
  });
});
