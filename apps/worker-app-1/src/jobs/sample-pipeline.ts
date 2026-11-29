/**
 * sample-pipeline -- queue-side shim for the SamplePipeline Workflow.
 *
 * Queue consumers are TRIGGERS, not workhorses: their invocations are
 * hard-capped at 15 minutes of wall time. Any job that does long work must
 * be a one-liner that creates a Workflow instance and ends -- the Workflow's
 * steps have unlimited wall time and durable per-step retries. See
 * `../workflows/sample-pipeline.ts` and docs/workflows.md.
 */

import { z } from 'zod';
import { defineJob } from '../define-job';
import { logger } from '../logger';

export const samplePipelineSchema = z.object({
  /** Caller-chosen id -- the pipeline is idempotent per jobId. */
  jobId: z.string().min(1),
  /** Optional URL for the simulated long I/O step. */
  sourceUrl: z.string().url().optional(),
});

export type SamplePipelineJobPayload = z.infer<typeof samplePipelineSchema>;

export const samplePipeline = defineJob({
  type: 'sample-pipeline',
  schema: samplePipelineSchema,
  handler: async ({ payload, env }) => {
    // The entire job: hand off to the Workflow. Do NOT await any pipeline
    // work here -- the instance runs durably on its own.
    const instance = await env.SAMPLE_PIPELINE.create({ params: payload });

    logger.info('sample-pipeline: workflow instance created', {
      data: { jobId: payload.jobId, instanceId: instance.id },
    });
  },
});

export default samplePipeline;
