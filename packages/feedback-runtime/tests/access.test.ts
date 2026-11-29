import { describe, expect, it } from 'vitest';
import { INTERNAL_TOKEN_HEADER, verifyInternalToken } from '../src/access';

function req(token?: string): Request {
  const headers = new Headers();
  if (token !== undefined) headers.set(INTERNAL_TOKEN_HEADER, token);
  return new Request('http://localhost/agent/workflows/x', { method: 'POST', headers });
}

describe('verifyInternalToken', () => {
  it('accepts the configured token', () => {
    expect(verifyInternalToken(req('s3cret-token'), 's3cret-token')).toBe(true);
  });

  it('rejects a wrong token, including one of the same length', () => {
    expect(verifyInternalToken(req('s3cret-tokeX'), 's3cret-token')).toBe(false);
    expect(verifyInternalToken(req('short'), 's3cret-token')).toBe(false);
  });

  it('rejects a request without the header', () => {
    expect(verifyInternalToken(req(), 's3cret-token')).toBe(false);
  });

  it('never admits anyone when no token is configured', () => {
    expect(verifyInternalToken(req(''), undefined)).toBe(false);
    expect(verifyInternalToken(req(''), '')).toBe(false);
    expect(verifyInternalToken(req('anything'), undefined)).toBe(false);
  });
});
