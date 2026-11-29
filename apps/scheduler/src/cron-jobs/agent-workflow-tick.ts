import { queueMeta } from '@ice-nine/otel';
import type { Env } from '../env';

/**
 * agent-workflow-tick -- daily 09:00 UTC tick that asks agent-1 to run its
 * `periodic-summary` Flue workflow.
 *
 * The scheduler stays a pure producer: it enqueues an `agent-workflow-tick`
 * envelope onto MAIN_QUEUE. The worker-app-1 consumer is responsible for
 * fanning the call out to agent-1 via the AGENT_1 service binding.
 */
export const cron = '0 9 * * *';

export async function handle(controller: ScheduledController, env: Env): Promise<void> {
  await env.MAIN_QUEUE.send({
    type: 'agent-workflow-tick',
    payload: {
      workflow: 'periodic-summary',
      input: { trigger: 'cron', payload: {} },
      scheduledAt: controller.scheduledTime,
      cron: controller.cron,
    },
    meta: queueMeta(),
  });
}
