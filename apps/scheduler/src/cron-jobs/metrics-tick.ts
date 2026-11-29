import { emitGauge } from '@ice-nine/otel';
import type { Env } from '../env';

/**
 * metrics-tick -- every 5 minutes, samples queue backlog metrics for the
 * main work queue and its DLQ and emits them as gauges.
 *
 * This job does NOT enqueue anything -- it reads `.metrics()` off the queue
 * producer bindings and emits directly via `emitGauge`. Runs behind the same
 * BYPASS_CRONS gate as every other cron job (previews don't run crons at
 * all, so this is belt-and-suspenders there too).
 */
export const cron = '*/5 * * * *';

interface QueueMetricsResult {
  backlogCount?: number;
  backlogBytes?: number;
  oldestMessageTimestamp?: number | null;
}

interface QueueWithMetrics {
  metrics(): Promise<QueueMetricsResult>;
}

function hasMetrics(q: unknown): q is QueueWithMetrics {
  return !!q && typeof (q as QueueWithMetrics).metrics === 'function';
}

type EmitFn = (
  name: string,
  value: number,
  attributes?: Record<string, string | number | boolean>
) => void;

/**
 * Collects backlog metrics for each named queue binding and emits gauges.
 *
 * Exported for unit testing. Defensive about missing `.metrics()` -- the
 * realtime queue metrics API is newer than some local `@cloudflare/workers-types`
 * versions declare, so bindings are typed as `unknown` and probed at runtime.
 */
export async function collectQueueMetrics(
  queues: { main?: unknown; dlq?: unknown },
  emit: EmitFn = emitGauge
): Promise<void> {
  for (const [label, q] of Object.entries(queues)) {
    if (!hasMetrics(q)) continue;
    try {
      const m = await q.metrics();
      const attrs = { 'queue.name': label };
      if (typeof m.backlogCount === 'number') {
        emit('queue.backlog.messages', m.backlogCount, attrs);
      }
      if (typeof m.backlogBytes === 'number') {
        emit('queue.backlog.bytes', m.backlogBytes, attrs);
      }
      if (typeof m.oldestMessageTimestamp === 'number') {
        emit('queue.oldest_message_age_ms', Math.max(0, Date.now() - m.oldestMessageTimestamp), attrs);
      }
    } catch {
      // metrics API unavailable or transiently failing -- never fail the cron.
    }
  }
}

export async function handle(_controller: ScheduledController, env: Env): Promise<void> {
  await collectQueueMetrics({ main: env.MAIN_QUEUE, dlq: env.MAIN_QUEUE_DLQ });
}
