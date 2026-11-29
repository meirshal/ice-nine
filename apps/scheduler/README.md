# @ice-nine/scheduler

Cloudflare Workers cron triggers. Replaces EventBridge Scheduler from the
AWS template. Pure producer: each cron entry enqueues a single envelope
onto MAIN_QUEUE for the worker-app-1 consumer to execute.

## Crons

| Cron expression | Job type | Notes |
|---|---|---|
| 0 9 * * * | daily-report | runs 09:00 UTC every day |
| */30 * * * * | cleanup-stale-uploads | runs every 30 minutes |

## Layout

    src/
      index.ts                    # exports { scheduled }
      env.ts                      # Env type
      cron-jobs/
        index.ts                  # cronJobs Map
        daily-report.ts
        cleanup-stale-uploads.ts
    tests/scheduler.test.ts
    wrangler.jsonc

## Preview env handling

Preview envs set BYPASS_CRONS=true and triggers.crons=[]; the scheduled()
handler short-circuits in either case.
