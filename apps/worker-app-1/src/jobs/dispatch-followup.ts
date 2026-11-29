/**
 * dispatch-followup -- example job that enqueues another job onto the same
 * queue, demonstrating chained / fan-out workflows.
 *
 * The producer binding is `env.MAIN_QUEUE`. We send a `sample-job` envelope
 * with a delay so the chain doesn't pile up instantly.
 */

import { z } from 'zod';
import { defineJob } from '../define-job';
import { logger } from '../logger';

export const dispatchFollowupSchema = z.object({
  /** Number of follow-up sample-job messages to enqueue. */
  count: z.number().int().min(1).max(50),
  /** Optional delay before the follow-ups are visible to the consumer. */
  delaySeconds: z.number().int().min(0).max(900).optional(),
  /** Optional correlation id propagated to each follow-up. */
  correlationId: z.string().optional(),
});

export type DispatchFollowupPayload = z.infer<typeof dispatchFollowupSchema>;

export const dispatchFollowup = defineJob({
  type: 'dispatch-followup',
  schema: dispatchFollowupSchema,
  handler: async ({ payload, env }) => {
    logger.info('dispatch-followup: enqueuing follow-ups', {
      data: {
        count: payload.count,
        delaySeconds: payload.delaySeconds,
        correlationId: payload.correlationId,
      },
    });

    // `sendBatch` is capped at 100 messages or 256 KB per call. Our schema
    // already caps `count` at 50 so a single `sendBatch` is sufficient.
    const messages = Array.from({ length: payload.count }, (_, i) => ({
      body: {
        type: 'sample-job',
        payload: {
          message: `follow-up #${i + 1} of ${payload.count}`,
          correlationId: payload.correlationId,
        },
      },
      ...(payload.delaySeconds !== undefined
        ? { delaySeconds: payload.delaySeconds }
        : {}),
    }));

    await env.MAIN_QUEUE.sendBatch(messages);

    logger.info('dispatch-followup: complete', {
      data: { enqueued: messages.length },
    });
  },
});

export default dispatchFollowup;
