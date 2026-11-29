import { emitGauge, instrumentScheduled } from '@ice-nine/otel';
import { logger } from '@ice-nine/common';
import { cronJobs } from './cron-jobs';
import type { Env } from './env';

async function scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
  emitGauge('cron.heartbeat', 1, { 'cron.spec': controller.cron });
  // Preview environments must not execute cron bodies. The synthesized
  // preview/dev env block comes from ONE shared __preview_template (which now
  // carries the real cron triggers so dev gets them), so the gate derives
  // from INFR_ENV rather than a per-env var: preview-* bypasses, everything
  // else runs. BYPASS_CRONS remains as an explicit manual override.
  if (env.BYPASS_CRONS === 'true' || env.INFR_ENV?.startsWith('preview-')) return;
  const jobs = cronJobs.get(controller.cron);
  if (!jobs || jobs.length === 0) {
    logger.warn('cron fired with no registered job', { data: { cron: controller.cron } });
    return;
  }
  const work = Promise.all(jobs.map((job) => job.handle(controller, env))).then(() => undefined);
  ctx.waitUntil(work);
  await work;
}

export default {
  scheduled: instrumentScheduled(scheduled),
} satisfies ExportedHandler<Env>;
