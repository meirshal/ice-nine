/**
 * Scheduler Worker env.
 *
 * The scheduler is a *producer-only* Worker: it owns no databases, no R2,
 * no KV. Its only side-effect is `env.MAIN_QUEUE.send(...)`.
 */

export interface JobEnvelope {
  type: string;
  payload: unknown;
  /**
   * Optional tracing/enqueue metadata set by producers (api-app-1, scheduler).
   * Absent for older/manually-enqueued messages -- fully backward compatible.
   */
  meta?: { traceparent?: string; tracestate?: string; enqueuedAt?: string };
}

export interface Env {
  /** Producer binding for the main work queue (consumed by worker-app-1). */
  MAIN_QUEUE: Queue<JobEnvelope>;

  /**
   * Producer binding for the main queue's dead-letter queue. Used ONLY for
   * `.metrics()` sampling in `metrics-tick` -- the scheduler never sends to
   * this queue.
   */
  MAIN_QUEUE_DLQ?: Queue<never>;

  /** "development" | "staging" | "production" | preview slug. */
  NODE_ENV: string;

  /**
   * When `"true"`, `scheduled()` short-circuits without dispatching anything.
   * Preview environments set this; their `triggers.crons` array is also
   * empty, so this is belt-and-suspenders.
   */
  BYPASS_CRONS: string;

  /** "dev" | "staging" | "prod" | preview slug -- drives cx.application.name in @ice-nine/otel. */
  INFR_ENV?: 'dev' | 'staging' | 'prod' | `preview-${string}`;

  // Observability (wrangler.jsonc → vars). Optional: telemetry is a no-op
  // without CORALOGIX_SEND_DATA_KEY, so these are safe to leave unset.
  CORALOGIX_DOMAIN?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_TRACES_SAMPLE_RATE?: string;

  // Observability secret — telemetry export is disabled unless set.
  CORALOGIX_SEND_DATA_KEY?: string;

  // ---------------------------------------------------------------------------
  // Cost monitoring — the daily cost-collect cron. All optional:
  // a missing credential silently skips that provider (otel no-op idiom).
  // ---------------------------------------------------------------------------

  /** Cloudflare account id (var — not secret). */
  CF_ACCOUNT_ID?: string;
  /** Cloudflare token with Account Analytics: Read (secret). */
  CF_ANALYTICS_TOKEN?: string;
}
