import type { Env } from '../env';

export const cron = '0 9 * * *';

export async function handle(controller: ScheduledController, env: Env): Promise<void> {
  await env.MAIN_QUEUE.send({type: 'daily-report', payload: {scheduledAt: controller.scheduledTime, cron: controller.cron}});
}
