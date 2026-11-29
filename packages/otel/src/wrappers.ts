import { registerLogSink } from '@ice-nine/common';
import { resolveOtelConfig, type OtelEnv } from './config';
import {
  runWithInvocation, withSpan, type Invocation,
} from './context';
import { TelemetryBuffer } from './export';
import { parseTraceparent, type Span } from './trace';
import { emitLog } from './logs';

interface ExecutionContextLike { waitUntil(p: Promise<unknown>): void }
interface RequestLike { method: string; url: string; headers: { get(name: string): string | null } }
interface ScheduledControllerLike { cron: string; scheduledTime: number }
interface MessageLike { id: string; attempts: number; body: unknown }
interface MessageBatchLike { queue: string; messages: readonly MessageLike[] }

export interface QueueEnvelopeMeta { traceparent?: string; tracestate?: string; enqueuedAt?: string }

let sinkRegistered = false;
function ensureLogSink(): void {
  if (sinkRegistered) return;
  sinkRegistered = true;
  registerLogSink((level, message, attributes) => {
    try { emitLog({ level, message, attributes }); } catch { /* never break logging */ }
  });
}

export function beginInvocation(env: OtelEnv, _ctx: ExecutionContextLike | undefined): Invocation | undefined {
  const config = resolveOtelConfig(env);
  if (!config.enabled) return undefined;
  ensureLogSink();
  const inv: Invocation = {
    config,
    buffer: new TelemetryBuffer(config),
    sampled: Math.random() < config.sampleRate,
  };
  return inv;
}

function finishInvocation(inv: Invocation, ctx: ExecutionContextLike | undefined): void {
  const flush = (inv.buffer as TelemetryBuffer).flush();
  if (ctx) ctx.waitUntil(flush);
}

export function instrumentFetch<Env extends OtelEnv>(
  handler: (req: never, env: Env, ctx: never) => Promise<Response> | Response
) {
  return async (req: RequestLike, env: Env, ctx: ExecutionContextLike): Promise<Response> => {
    const inv = beginInvocation(env, ctx);
    if (!inv) return handler(req as never, env, ctx as never);
    const url = new URL(req.url);
    try {
      return await runWithInvocation(inv, () =>
        withSpan(
          `${req.method} ${url.pathname}`,
          {
            kind: 'SERVER',
            parent: parseTraceparent(req.headers.get('traceparent')),
            attributes: { 'http.request.method': req.method, 'url.path': url.pathname },
          },
          async (span) => {
            const res = await handler(req as never, env, ctx as never);
            span?.setAttribute('http.response.status_code', res.status);
            if (res.status >= 500 && span && span.toData().status !== 'ERROR') {
              span.recordException(new Error(`HTTP ${res.status}`));
            }
            return res;
          }
        )
      );
    } finally {
      finishInvocation(inv, ctx);
    }
  };
}

export function instrumentScheduled<Env extends OtelEnv>(
  handler: (controller: never, env: Env, ctx: never) => Promise<void>
) {
  return async (controller: ScheduledControllerLike, env: Env, ctx: ExecutionContextLike): Promise<void> => {
    const inv = beginInvocation(env, ctx);
    if (!inv) return handler(controller as never, env, ctx as never);
    try {
      await runWithInvocation(inv, () =>
        withSpan(`cron ${controller.cron}`, {
          kind: 'SERVER',
          attributes: { 'faas.cron': controller.cron, 'faas.trigger': 'timer' },
        }, () => handler(controller as never, env, ctx as never))
      );
    } finally {
      finishInvocation(inv, ctx);
    }
  };
}

export function instrumentQueue<Env extends OtelEnv>(
  handler: (batch: never, env: Env, ctx: never) => Promise<void>
) {
  return async (batch: MessageBatchLike, env: Env, ctx: ExecutionContextLike): Promise<void> => {
    const inv = beginInvocation(env, ctx);
    if (!inv) return handler(batch as never, env, ctx as never);
    try {
      await runWithInvocation(inv, () => handler(batch as never, env, ctx as never));
    } finally {
      finishInvocation(inv, ctx);
    }
  };
}

export async function withQueueMessageSpan<T>(
  message: MessageLike,
  fn: (span: Span | undefined) => Promise<T>
): Promise<T> {
  const body = message.body as { type?: string; meta?: QueueEnvelopeMeta } | undefined;
  return withSpan(
    `queue ${body?.type ?? 'unknown'}`,
    {
      kind: 'CONSUMER',
      parent: parseTraceparent(body?.meta?.traceparent),
      attributes: {
        'messaging.message.id': message.id,
        'messaging.message.delivery_attempt': message.attempts,
        ...(body?.type ? { 'ice_nine.job.type': body.type } : {}),
      },
    },
    fn
  );
}
