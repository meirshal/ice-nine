# @ice-nine/scheduler

Cloudflare Workers cron triggers. Replaces EventBridge Scheduler from the
AWS template. Pure producer: each cron entry enqueues a single envelope
onto MAIN_QUEUE for the worker-app-1 consumer to execute.

## Crons

| Cron expression | Job type | Notes |
|---|---|---|
| 0 9 * * * | agent-workflow-tick | 09:00 UTC daily — runs agent-1's `periodic-summary` workflow via worker-app-1 (needs `INTERNAL_TRIGGER_TOKEN`) |
| */5 * * * * | metrics-tick | queue backlog gauges (no enqueue) |
| 30 5 * * * | cost-collect | daily cost gauges (no-op without `CF_ANALYTICS_TOKEN`) |

## Layout

    src/
      index.ts                    # exports { scheduled }
      env.ts                      # Env type
      cron-jobs/
        index.ts                  # cronJobs Map
        agent-workflow-tick.ts
        metrics-tick.ts
        cost-collect.ts
    tests/scheduler.test.ts
    wrangler.jsonc

## Preview env handling

Preview envs set BYPASS_CRONS=true and triggers.crons=[]; the scheduled()
handler short-circuits in either case.
