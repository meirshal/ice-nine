import { Hono } from 'hono';
import { admin, flue } from '@flue/runtime/routing';
import {
  beginInvocation, parseTraceparent, runWithInvocation, withSpan,
  type TelemetryBuffer,
} from '@ice-nine/otel';
import { registerGenAiObserver } from './observability';
// Feedback-loop capture: archives every turn to Postgres. No-op
// unless ARCHIVE_ENABLED=true. Registration is a module side effect — see
// src/archive.ts (thin glue) and @ice-nine/feedback-runtime's src/archive.ts
// for the actual machinery.
import './archive';
import { verifyAccess } from './lib/access';
import type { Env } from './env';

// Registers Flue's `observe()` subscriber once at module scope, mapping
// `turn` / `tool_call` events into GenAI agent-graph spans (see
// `src/observability.ts`). Safe to call unconditionally — it no-ops when
// telemetry isn't configured for the current env.
registerGenAiObserver();

const app = new Hono<{ Bindings: Env }>();

// Wraps every request in an OTel invocation (ALS-scoped span + buffer),
// flushed via `waitUntil` after the response is produced. This is the HTTP
// path's root span that `src/observability.ts`'s subscriber re-parents its
// GenAI spans onto. The DO/WebSocket path (Flue's hibernated chat handling)
// never passes through this middleware, so the subscriber falls back to a
// standalone immediate send in that case — see `src/observability.ts`.
app.use('*', async (c, next) => {
  const inv = beginInvocation(c.env, c.executionCtx);
  if (!inv) return next();
  try {
    await runWithInvocation(inv, () =>
      withSpan(
        `${c.req.method} ${new URL(c.req.url).pathname}`,
        {
          kind: 'SERVER',
          parent: parseTraceparent(c.req.header('traceparent')),
          attributes: { 'http.request.method': c.req.method },
        },
        async (span) => {
          await next();
          span?.setAttribute('http.response.status_code', c.res.status);
        }
      )
    );
  } finally {
    c.executionCtx.waitUntil((inv.buffer as TelemetryBuffer).flush());
  }
});

// Read-only deployment inspection: GET /agent/admin/{agents,runs,runs/:id}.
// Registered before the `/agent` mount so the longer prefix wins.
//
// The admin surface exposes every run across all users, so it must not
// trust the front door blindly. Verify the forwarded CF Access JWT before the
// mount runs; 401 when it's missing / invalid. (The per-agent chat gates in
// src/agents/chat.ts and the workflow route gate self-defend the same way.)
app.use('/agent/admin', async (c, next) => {
  const payload = await verifyAccess(c.req.raw, c.env);
  if (!payload) return c.json({ error: 'unauthorized' }, 401);
  return next();
});
app.use('/agent/admin/*', async (c, next) => {
  const payload = await verifyAccess(c.req.raw, c.env);
  if (!payload) return c.json({ error: 'unauthorized' }, 401);
  return next();
});
app.mount('/agent/admin', admin().fetch);

// `mount` (not `route`) so the `/agent` prefix is stripped from the request
// URL itself before flue() sees it. Flue's HTTP agent handler forwards the
// raw request to the agents-SDK router, which matches `/agents/<name>/<id>`
// only at the path root — a prefixed URL would 404.
app.mount('/agent', flue().fetch);

export default app;
