import { z, ZodError } from 'zod';
import { instrumentQueue, withQueueMessageSpan } from '@ice-nine/otel';
import { logger } from './logger';
import { jobByType } from './jobs';
import type { Env, JobEnvelope } from './env';

const envelopeShape = z.object({
  type: z.string().min(1),
  payload: z.unknown(),
  meta: z
    .object({
      traceparent: z.string().optional(),
      tracestate: z.string().optional(),
      enqueuedAt: z.string().optional(),
    })
    .optional(),
});

function backoffSeconds(attempts: number): number {
  return Math.min(900, 30 * 2 ** Math.max(0, attempts));
}

/** Matches `max_retries: 3` in wrangler.jsonc -- attempts is 0-indexed at first delivery. */
const MAX_RETRIES = 3;

async function queue(batch: MessageBatch<JobEnvelope>, env: Env, ctx: ExecutionContext): Promise<void> {
  logger.info('queue: batch received', { data: { queue: batch.queue, size: batch.messages.length } });
  for (const msg of batch.messages) {
    await withQueueMessageSpan(msg, async (span) => {
      const startedAt = Date.now();
      let envelope: JobEnvelope;
      try {
        envelope = envelopeShape.parse(msg.body) as JobEnvelope;
      } catch (error) {
        logger.error('queue: invalid envelope, dropping', { data: { messageId: msg.id, attempts: msg.attempts }, error });
        span?.setAttribute('ice_nine.job.outcome', 'ok');
        msg.ack();
        return;
      }
      const def = jobByType.get(envelope.type);
      if (!def) {
        logger.error('queue: unknown job type, dropping', { data: { type: envelope.type, messageId: msg.id, attempts: msg.attempts } });
        span?.setAttribute('ice_nine.job.outcome', 'ok');
        msg.ack();
        return;
      }
      let payload: unknown;
      try {
        payload = def.schema.parse(envelope.payload);
      } catch (error) {
        const issues = error instanceof ZodError ? error.issues : undefined;
        logger.error('queue: payload validation failed, dropping', { data: { type: envelope.type, messageId: msg.id, attempts: msg.attempts, issues }, error });
        span?.setAttribute('ice_nine.job.outcome', 'ok');
        msg.ack();
        return;
      }
      try {
        await def.handler({ payload, env, ctx });
        msg.ack();
        span?.setAttribute('ice_nine.job.outcome', 'ok');
        logger.info('queue: job complete', { data: { type: envelope.type, messageId: msg.id, attempts: msg.attempts, durationMs: Date.now() - startedAt } });
      } catch (error) {
        const delaySeconds = backoffSeconds(msg.attempts);
        span?.recordException(error);
        span?.setAttribute('ice_nine.job.outcome', msg.attempts + 1 >= MAX_RETRIES ? 'dlq-bound' : 'retry');
        logger.error('queue: job failed, retrying', { data: { type: envelope.type, messageId: msg.id, attempts: msg.attempts, delaySeconds, durationMs: Date.now() - startedAt }, error });
        msg.retry({ delaySeconds });
      }
    });
  }
}

// Workflow classes must be exported from the Worker entry so the runtime can
// bind them (`workflows[].class_name` in wrangler.jsonc).
export { SamplePipeline } from './workflows/sample-pipeline';

export default {
  queue: instrumentQueue(queue),
} satisfies ExportedHandler<Env, JobEnvelope>;
