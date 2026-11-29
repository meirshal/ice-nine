import { describe, it, expect } from 'vitest';
import {
  stripInternalHeaders,
  isAgentPath,
  agentTargetPath,
  isSignoutPath,
  buildSignoutResponse,
} from '../workers/routing';

describe('isAgentPath', () => {
  it('matches the agent + workflows surfaces', () => {
    for (const p of [
      '/agent',
      '/agent/',
      '/agent/agents/chat/x',
      '/workflows',
      '/workflows/periodic-summary',
    ]) {
      expect(isAgentPath(p)).toBe(true);
    }
  });
  it('does not match app routes', () => {
    for (const p of ['/', '/chat', '/api-ping', '/agentic', '/workflowsx']) {
      expect(isAgentPath(p)).toBe(false);
    }
  });
});

describe('agentTargetPath', () => {
  it('passes /agent/* through unchanged (with query)', () => {
    expect(agentTargetPath(new URL('https://x/agent/agents/chat/1?a=2'))).toBe(
      '/agent/agents/chat/1?a=2',
    );
  });
  it('rewrites /workflows/* -> /agent/workflows/*', () => {
    expect(agentTargetPath(new URL('https://x/workflows/periodic-summary'))).toBe(
      '/agent/workflows/periodic-summary',
    );
    expect(agentTargetPath(new URL('https://x/workflows'))).toBe('/agent/workflows');
  });
});

describe('isSignoutPath', () => {
  it('matches /logout and /signout only', () => {
    expect(isSignoutPath('/logout')).toBe(true);
    expect(isSignoutPath('/signout')).toBe(true);
    expect(isSignoutPath('/logouts')).toBe(false);
    expect(isSignoutPath('/')).toBe(false);
  });
});

describe('buildSignoutResponse', () => {
  it('clears the cookie and redirects to CF Access logout with returnTo', () => {
    const res = buildSignoutResponse(
      'https://example-team.cloudflareaccess.com',
      'https://dev.demo.example.com',
    );
    expect(res.status).toBe(302);
    const loc = res.headers.get('Location')!;
    expect(loc).toContain('/cdn-cgi/access/logout');
    expect(loc).toContain(encodeURIComponent('https://dev.demo.example.com/logged-out'));
    expect(res.headers.get('Set-Cookie')).toContain('CF_Authorization=;');
    expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });
  it('accepts a bare team slug', () => {
    const res = buildSignoutResponse('example-team', 'https://dev.demo.example.com');
    expect(res.headers.get('Location')).toContain(
      'https://example-team.cloudflareaccess.com/cdn-cgi/access/logout',
    );
  });
});

describe('stripInternalHeaders', () => {
  it('removes x-internal-token so a public caller can never supply it', () => {
    const h = new Headers({ 'x-internal-token': 'forged', 'cf-access-jwt-assertion': 'jwt', traceparent: 'tp' });
    stripInternalHeaders(h);
    expect(h.has('x-internal-token')).toBe(false);
    expect(h.get('cf-access-jwt-assertion')).toBe('jwt');
    expect(h.get('traceparent')).toBe('tp');
  });
});
