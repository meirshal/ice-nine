/**
 * defineJob -- factory for queue-message handlers.
 *
 * Each job has:
 *   - `type`: a stable string identifier carried in the envelope's `type`
 *     field; the consumer dispatches by this value.
 *   - `schema`: a Zod schema that validates the message payload before the
 *     handler runs (zero trust toward what's on the queue).
 *   - `handler`: async function invoked once payload is valid; receives the
 *     env bindings and the Worker `ExecutionContext` for `waitUntil` /
 *     `passThroughOnException`.
 *
 * Returns a `JobDefinition<T>` -- jobs are registered in `jobs/index.ts`,
 * the queue handler in `index.ts` dispatches by `type`.
 *
 * This is the Cloudflare port of `apps/worker-app-1/src/lib/define-job.ts`
 * from the source template. Differences:
 *   - No `dispatch()` / `dispatchBatch()` on the def itself; producers call
 *     `env.MAIN_QUEUE.send({ type, payload })` directly. This avoids a
 *     hidden circular import between producer and consumer code paths.
 *   - The handler takes `(payload, env, ctx)` instead of `(payload)` -- in
 *     Workers there is no module-level singleton; bindings travel through
 *     the env arg.
 *   - No `visibilityHeartbeatSeconds`: CF Queues lease a message for the
 *     batch invocation only (15 min hard wall, no extension).
 */

import type { z } from 'zod';
import type { Env } from './env';

export interface JobHandlerArgs<T> {
  /** Zod-parsed payload. */
  payload: T;
  /** Worker bindings + vars + secrets. */
  env: Env;
  /** Worker ExecutionContext (waitUntil / passThroughOnException). */
  ctx: ExecutionContext;
}

export interface JobDefinition<T = unknown> {
  /** Stable identifier carried in the queue envelope's `type` field. */
  type: string;
  /** Zod schema validating the message payload. */
  schema: z.ZodType<T>;
  /** Handler invoked once `schema.parse(payload)` succeeds. */
  handler: (args: JobHandlerArgs<T>) => Promise<void>;
}

/**
 * Define a job. Pure factory -- it does not mutate any global registry.
 * Jobs are collected explicitly in `jobs/index.ts`.
 */
export function defineJob<T>(config: {
  type: string;
  schema: z.ZodType<T>;
  handler: (args: JobHandlerArgs<T>) => Promise<void>;
}): JobDefinition<T> {
  return {
    type: config.type,
    schema: config.schema,
    handler: config.handler,
  };
}
