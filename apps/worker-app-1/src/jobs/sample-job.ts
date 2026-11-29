/**
 * sample-job -- minimal end-to-end demo of a Cloudflare Queues job.
 *
 * Logs the message, then issues a trivial query through Hyperdrive (when
 * provisioned) to prove the database adapter path works from inside a Queue
 * consumer. The query is wrapped so an unconfigured local environment
 * doesn't fail the whole handler.
 */

import { z } from 'zod';
import { defineJob } from '../define-job';
import { logger } from '../logger';

export const sampleJobSchema = z.object({
  message: z.string().min(1, 'message must not be empty'),
  /** Optional correlation id propagated by the producer for tracing. */
  correlationId: z.string().optional(),
  /** Poison flag: when true, handler throws immediately (exercises retry → DLQ → alert). */
  poison: z.boolean().optional(),
});

export type SampleJobPayload = z.infer<typeof sampleJobSchema>;

export const sampleJob = defineJob({
  type: 'sample-job',
  schema: sampleJobSchema,
  handler: async ({ payload, env }) => {
    if (payload.poison) {
      throw new Error('poisoned test job (intentional, exercises retry → DLQ → alert)');
    }

    logger.info('sample-job: received', {
      data: {
        message: payload.message,
        correlationId: payload.correlationId,
      },
    });

    // Demonstrate Hyperdrive access. The Prisma adapter expects a `pg` Pool
    // built from the Hyperdrive connection string. We keep this lazy so
    // local `wrangler dev` works without a configured Hyperdrive.
    try {
      const { PrismaClient } = await import('@ice-nine/database');
      const { PrismaPg } = await import('@prisma/adapter-pg');
      const { Pool } = await import('pg');

      const pool = new Pool({
        connectionString: env.HYPERDRIVE.connectionString,
      });
      const adapter = new PrismaPg(pool);
      // The generated client typing varies depending on schema; cast loosely
      // so this file compiles before `prisma generate` has been run.
      const prisma = new (PrismaClient as unknown as new (args: {
        adapter: unknown;
      }) => { $queryRaw: (s: TemplateStringsArray) => Promise<unknown>; $disconnect: () => Promise<void> })({
        adapter,
      });

      try {
        await prisma.$queryRaw`SELECT 1`;
        logger.info('sample-job: db query ok');
      } finally {
        await prisma.$disconnect();
      }
    } catch (error) {
      logger.warn('sample-job: db check skipped', { error });
    }

    logger.info('sample-job: complete', {
      data: { correlationId: payload.correlationId },
    });
  },
});

export default sampleJob;
