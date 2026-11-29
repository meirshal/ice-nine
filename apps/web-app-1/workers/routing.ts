/**
 * Pure front-door routing helpers for web-app-1.
 *
 * web-app-1 is the single public Worker (the gateway was removed). Its Worker
 * entry (`workers/app.ts`) uses these helpers to decide, before handing off to
 * React Router, whether a request is the agent surface (proxied to agent-1 over
 * the `AGENT_1` service binding) or a sign-out request.
 *
 * Keeping the decisions pure makes them trivial to unit test without workerd
 * bindings.
 */

/** True for the agent chat surface (`/agent*`) and workflow trigger surface (`/workflows*`). */
export function isAgentPath(pathname: string): boolean {
  return (
    pathname === '/agent' ||
    pathname.startsWith('/agent/') ||
    pathname === '/workflows' ||
    pathname.startsWith('/workflows/')
  );
}

/**
 * Path (with query) to forward to the agent-1 service binding. Flue is mounted
 * at `/agent` inside agent-1, so `/agent/*` passes through unchanged and
 * `/workflows/*` is rewritten to `/agent/workflows/*`.
 */
export function agentTargetPath(url: URL): string {
  if (url.pathname === '/workflows' || url.pathname.startsWith('/workflows/')) {
    return '/agent' + url.pathname + url.search;
  }
  return url.pathname + url.search;
}

export function isSignoutPath(pathname: string): boolean {
  return pathname === '/logout' || pathname === '/signout';
}

/**
 * Clear the CF_Authorization cookie and 302 to CF Access's logout endpoint,
 * returning the user to `<origin>/logged-out`. `cfAccessTeam` may be a full
 * URL (e.g. `https://team.cloudflareaccess.com`) or a bare team slug.
 */
export function buildSignoutResponse(cfAccessTeam: string, origin: string): Response {
  const teamBase = cfAccessTeam.startsWith('http')
    ? cfAccessTeam.replace(/\/$/, '')
    : `https://${cfAccessTeam}.cloudflareaccess.com`;
  const returnTo = `${origin}/logged-out`;
  const logoutUrl = `${teamBase}/cdn-cgi/access/logout?returnTo=${encodeURIComponent(returnTo)}`;
  const expiredCookie =
    'CF_Authorization=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; Secure; SameSite=Lax';
  return new Response(null, {
    status: 302,
    headers: {
      Location: logoutUrl,
      'Set-Cookie': expiredCookie,
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * Headers only internal Workers may set. agent-1 admits cron-triggered
 * workflow runs on `x-internal-token` alone, so the public front door must
 * never let a caller supply it.
 */
export const INTERNAL_ONLY_HEADERS = ['x-internal-token'] as const;

/** Remove internal-only headers from a request about to be proxied. */
export function stripInternalHeaders(headers: Headers): Headers {
  for (const name of INTERNAL_ONLY_HEADERS) headers.delete(name);
  return headers;
}
