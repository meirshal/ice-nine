import type { Env } from '../env';

export const cron = '*/30 * * * *';

export async function handle(controller: ScheduledController, env: Env): Promise<void> {
  await env.MAIN_QUEUE.send({type: 'cleanup-stale-uploads', payload: {scheduledAt: controller.scheduledTime, cron: controller.cron}});
}
