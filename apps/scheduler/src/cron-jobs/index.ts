import type { Env } from '../env';

export interface CronJob {
  cron: string;
  handle: (controller: ScheduledController, env: Env) => Promise<void>;
}

import * as daily from './daily-report';
import * as cleanup from './cleanup-stale-uploads';
import * as agentWorkflowTick from './agent-workflow-tick';
import * as metricsTick from './metrics-tick';
import * as costCollect from './cost-collect';

const all: CronJob[] = [
  { cron: daily.cron, handle: daily.handle },
  { cron: cleanup.cron, handle: cleanup.handle },
  { cron: agentWorkflowTick.cron, handle: agentWorkflowTick.handle },
  { cron: metricsTick.cron, handle: metricsTick.handle },
  { cron: costCollect.cron, handle: costCollect.handle },
];

/**
 * Map of cron expression -> list of jobs that should fire on that schedule.
 *
 * Multiple jobs can share a single cron expression (e.g. both `daily-report`
 * and `agent-workflow-tick` fire at `0 9 * * *`). The scheduler entry point
 * dispatches every job in the bucket for the firing cron.
 */
export const cronJobs: Map<string, CronJob[]> = new Map();
for (const job of all) {
  const bucket = cronJobs.get(job.cron);
  if (bucket) bucket.push(job);
  else cronJobs.set(job.cron, [job]);
}
