/**
 * Helper to create a primary work queue + dead-letter queue pair.
 *
 *
 * The queue NAMES are intentionally deterministic so wrangler.jsonc consumer blocks can
 * reference them statically (no Pulumi-output piping required at deploy time).
 */
import * as cloudflare from '@pulumi/cloudflare';
import * as pulumi from '@pulumi/pulumi';
import { PROJECT_PREFIX } from '../naming';

export interface CreateQueuePairArgs {
  /** Cloudflare account ID. */
  accountId: pulumi.Input<string>;
  /** Environment slug, e.g. `dev`, `staging`, `prod`, or `preview-pr-42`. */
  envName: string;
  /** Logical base, e.g. `work` (default) or `main`. */
  baseName?: string;
}

export interface QueuePairResult {
  main: cloudflare.Queue;
  dlq: cloudflare.Queue;
  mainName: string;
  dlqName: string;
}

/**
 * Create the primary work queue and its dead-letter queue.
 *
 * The consumer wiring (`cloudflare.QueueConsumer`) is left to the caller — for the template
 * we let wrangler.jsonc own the consumer config.
 */
export function createQueuePair(args: CreateQueuePairArgs): QueuePairResult {
  const base = args.baseName ?? 'work';
  const mainName = `${PROJECT_PREFIX}-${base}-${args.envName}`;
  const dlqName = `${PROJECT_PREFIX}-${base}-${args.envName}-dlq`;

  const main = new cloudflare.Queue(`${base}-${args.envName}`, {
    accountId: args.accountId,
    queueName: mainName,
  });

  const dlq = new cloudflare.Queue(`${base}-${args.envName}-dlq`, {
    accountId: args.accountId,
    queueName: dlqName,
  });

  return { main, dlq, mainName, dlqName };
}
