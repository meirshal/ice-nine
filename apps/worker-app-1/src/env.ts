/**
 * Bindings and environment variables provided to the Worker by Cloudflare.
 *
 * Bindings are declared in `wrangler.jsonc` (`hyperdrive`, `r2_buckets`, `kv_namespaces`,
 * `queues.producers`). Secrets are provisioned at deploy time via
 * `wrangler secret put` and surface as plain string properties here.
 */

export interface Env {
  // ---------------------------------------------------------------------------
  // Bindings (declared in wrangler.jsonc)
  // ---------------------------------------------------------------------------

  /** Hyperdrive binding -- pooled Postgres connection string for Prisma adapter. */
  HYPERDRIVE: Hyperdrive;

  /** R2 bucket binding -- object storage for documents and uploads. */
  BUCKET: R2Bucket;

  /** KV namespace binding -- low-latency key/value store. */
  KV: KVNamespace;

  /**
   * Producer binding for the main work queue.
   *
   * Bound on the consumer worker (this app) so jobs can enqueue follow-up
   * jobs while running, mirroring the AWS pattern where workers were also
   * producers via the SQS client.
   */
  MAIN_QUEUE: Queue<JobEnvelope>;

  /**
   * Service binding to the agent-1 Worker.
   *
   * Used by `agent-workflow-tick` to invoke Flue workflows (e.g.
   * `/agent/workflows/periodic-summary`) via the agent's own HTTP surface.
   */
  AGENT_1: Fetcher;

  /**
   * Workflow binding for the sample pipeline (`workflows` in wrangler.jsonc).
   *
   * The `sample-pipeline` queue job is a thin shim that calls
   * `SAMPLE_PIPELINE.create({ params })` -- long work happens in the
   * Workflow's steps (unlimited wall time), never in the queue consumer
   * (15-minute hard cap). See `src/workflows/sample-pipeline.ts`.
   */
  SAMPLE_PIPELINE: Workflow;

  // ---------------------------------------------------------------------------
  // Vars (declared in wrangler.jsonc `vars`)
  // ---------------------------------------------------------------------------

  /** "development" | "staging" | "production" | preview slug. */
  NODE_ENV: string;

  /** Compatibility flag for the scheduler -- carried here purely for type uniformity. */
  BYPASS_CRONS: string;

  /** "dev" | "staging" | "prod" | preview slug -- drives cx.application.name in @ice-nine/otel. */
  INFR_ENV?: 'dev' | 'staging' | 'prod' | `preview-${string}`;

  // Observability (wrangler.jsonc → vars). Optional: telemetry is a no-op
  // without CORALOGIX_SEND_DATA_KEY, so these are safe to leave unset.
  CORALOGIX_DOMAIN?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_TRACES_SAMPLE_RATE?: string;

  // ---------------------------------------------------------------------------
  // Secrets (set via `wrangler secret put`)
  // ---------------------------------------------------------------------------

  /** Optional database direct URL for migrations / out-of-band tooling. */
  DIRECT_URL?: string;

  // Observability secret — telemetry export is disabled unless set.
  CORALOGIX_SEND_DATA_KEY?: string;

  /**
   * Shared secret sent to agent-1 so cron-triggered workflows pass its auth
   * gate (the relay has no user, hence no CF Access JWT). Must equal agent-1's
   * INTERNAL_TRIGGER_TOKEN. Unset = cron-triggered workflows are skipped.
   */
  INTERNAL_TRIGGER_TOKEN?: string;
}

/**
 * Job envelope schema -- the shape of every message on the main queue.
 *
 * `type` selects the handler; `payload` is the Zod-validated job payload.
 * Each job's Zod schema parses `payload` before the handler is invoked.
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
