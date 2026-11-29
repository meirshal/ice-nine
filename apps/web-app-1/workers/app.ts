import { createRequestHandler } from 'react-router';
import { currentTraceparent, instrumentFetch } from '@ice-nine/otel';
import { requireAccess } from '../app/lib/auth.server';
import {
  isAgentPath,
  agentTargetPath,
  isSignoutPath,
  buildSignoutResponse,
  stripInternalHeaders,
} from './routing';

// Augment React Router's AppLoadContext so loaders/actions can access bindings.
// `context.cloudflare.env` exposes vars (e.g. CF_ACCESS_TEAM, CF_ACCESS_AUD,
// PUBLIC_API_URL) plus bindings like the `API` / `AGENT_1` service bindings and
// `ASSETS`.
declare module 'react-router' {
  interface AppLoadContext {
    cloudflare: {
      env: Env;
      ctx: ExecutionContext;
    };
  }
}

// `virtual:react-router/server-build` is provided by `@react-router/dev/vite` —
// it's the compiled SSR server bundle for the app.
const handle = createRequestHandler(
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — virtual module emitted by the React Router Vite plugin
  () => import('virtual:react-router/server-build'),
  import.meta.env.MODE,
);

export default {
  fetch: instrumentFetch((request: Request, env: Env, ctx: ExecutionContext) => {
    const url = new URL(request.url);

    // Sign-out: clear the CF_Authorization cookie + bounce to CF Access logout.
    if (isSignoutPath(url.pathname)) {
      return buildSignoutResponse(env.CF_ACCESS_TEAM, url.origin);
    }

    // BFF proxy: the agent chat + workflow surfaces live in agent-1 (internal,
    // no public URL). web-app-1 is the only public Worker; CF Access fronts this
    // host at the edge, but we do NOT rely on that alone (AUTH-3): verify the
    // CF Access JWT here before forwarding, so a request that somehow reaches
    // this Worker without a valid token can't be proxied to agent-1. On success
    // we reuse the original Request (WebSocket upgrade preserved); on failure we
    // return the 401 from requireAccess() without touching the service binding.
    if (isAgentPath(url.pathname)) {
      return (async () => {
        try {
          await requireAccess(request, env);
        } catch (err) {
          if (err instanceof Response) return err;
          return new Response('Unauthorized', { status: 401 });
        }
        const target = new URL(agentTargetPath(url), url.origin);
        const proxiedRequest = new Request(target.toString(), request);
        stripInternalHeaders(proxiedRequest.headers);
        const tp = currentTraceparent();
        if (tp) proxiedRequest.headers.set('traceparent', tp);
        return env.AGENT_1.fetch(proxiedRequest);
      })();
    }

    return handle(request, { cloudflare: { env, ctx } });
  }),
} satisfies ExportedHandler<Env>;
