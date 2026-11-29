/**
 * `apps/api-app-1` — Hono v4 on Cloudflare Workers.
 *
 * Replaces the AWS `@hono/node-server` build of the same app with a pure
 * Worker that uses CF-native primitives:
 *
 *   - Auth: Cloudflare Access JWT (see `middleware/auth.ts`)
 *   - DB:   Prisma + `@prisma/adapter-pg` against `env.HYPERDRIVE`
 *   - Queue producer: `env.MAIN_QUEUE.send(...)`
 *   - Object storage: `env.BUCKET` (R2)
 *   - Cache / coordination: `env.KV`
 *
 */

import { Hono } from 'hono';
import { instrumentFetch, instrumentQueue, activeSpan } from '@ice-nine/otel';
import { healthRoutes } from './routes/health';
import { profileRoutes } from './routes/profile';
import { workflowRoutes } from './routes/workflow';
import { uploadRoutes } from './routes/upload';
import { supportRoutes } from './routes/support';
import { reviewRoutes } from './routes/reviews';
import { loggerMiddleware } from './middleware/logger';
import { errorHandler } from './middleware/error-handler';
import type { AppEnv, Env, QueueMessage } from './env';

const app = new Hono<AppEnv>();

// ---------------------------------------------------------------------------
// Global middleware
// ---------------------------------------------------------------------------

app.use('*', loggerMiddleware());
app.use('*', async (c, next) => {
  await next();
  const span = activeSpan();
  if (span && c.req.routePath) span.setAttribute('http.route', c.req.routePath);
});
app.onError(errorHandler);

// ---------------------------------------------------------------------------
// Routes — each module owns its own auth requirement.
// ---------------------------------------------------------------------------

app.route('/', healthRoutes);
app.route('/', profileRoutes);
app.route('/', workflowRoutes);
app.route('/', uploadRoutes);
app.route('/', supportRoutes);
app.route('/', reviewRoutes);

// ---------------------------------------------------------------------------
// 404 fallback — JSON so clients can decode it consistently.
// ---------------------------------------------------------------------------

app.notFound((c) =>
  c.json({ error: 'not found', path: c.req.path }, 404),
);

// ---------------------------------------------------------------------------
// Worker default export.
//
// `fetch` handles HTTP; `queue` is exported for symmetry but this app is a
// queue *producer* (not consumer) — the real consumer lives in
// `apps/worker-app-1`. We log unexpected deliveries and ack so messages
// don't loop forever should the binding be misconfigured.
// ---------------------------------------------------------------------------

export default {
  fetch: instrumentFetch(app.fetch),

  queue: instrumentQueue(async (batch: MessageBatch<QueueMessage>, _env: Env): Promise<void> => {
    for (const msg of batch.messages) {
      console.warn(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'warn',
          message: 'unexpected queue delivery to api-app-1 producer',
          data: {
            queue: batch.queue,
            messageId: msg.id,
            type: (msg.body as { type?: string } | undefined)?.type,
          },
        }),
      );
      msg.ack();
    }
  }),
} satisfies ExportedHandler<Env, QueueMessage>;
