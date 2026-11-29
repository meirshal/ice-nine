/**
 * Worker environment bindings for the Flue-powered agent-1 Worker.
 *
 * Wired up by `wrangler.jsonc`. The `LOADER` binding is required by
 * `@cloudflare/shell` for the codemode sandbox. `HYPERDRIVE`, `BUCKET`, `KV`
 * and `MAIN_QUEUE` are available-but-currently-unused — they survive across
 * the Flue migration so a future workflow can reach Postgres / R2 / KV / the
 * shared queue without re-touching the wrangler config.
 */
export interface Env {
  // ---- vars ----
  CF_ACCESS_TEAM: string;
  CF_ACCESS_AUD: string;

  /** "dev" | "staging" | "prod" | preview slug -- drives cx.application.name in @ice-nine/otel. */
  INFR_ENV?: 'dev' | 'staging' | 'prod' | `preview-${string}`;

  // Observability (wrangler.jsonc → vars). Optional: telemetry is a no-op
  // without CORALOGIX_SEND_DATA_KEY, so these are safe to leave unset.
  // OTEL_GENAI_CAPTURE_CONTENT gates whether GenAI spans include prompt/
  // completion message bodies (`gen_ai.input.messages` / `.output.messages`)
  // — off by default since agent-1 handles user content.
  CORALOGIX_DOMAIN?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_TRACES_SAMPLE_RATE?: string;
  OTEL_GENAI_CAPTURE_CONTENT?: string;

  /** Feedback-loop capture. Gates the conversation-archive observer
   * in `src/archive.ts` — no-op unless "true" (and HYPERDRIVE is bound). */
  ARCHIVE_ENABLED?: string;

  /** Feedback-loop eval-run workflow. Caps how many active
   * DatasetItem rows a single `eval-run` invocation replays. Defaults to 50
   * when unset (see `src/workflows/eval-run.ts`). */
  EVAL_MAX_CASES?: string;
  /** Feedback-loop eval-run workflow. Total input+output token
   * budget across replay + judge calls for one `eval-run` invocation; once
   * hit, remaining cases are counted as `skipped` rather than replayed.
   * Defaults to 500000 when unset. */
  EVAL_TOKEN_BUDGET?: string;
  /** Feedback-loop eval-run workflow. Per-episode wall-clock
   * budget in milliseconds — chat episodes pass this as
   * `AbortSignal.timeout(ms)` to `session.prompt()`; workflow episodes race
   * `run(ctx)` against a timer with the same budget. Defaults to 180000
   * (3 min) when unset. */
  EVAL_EPISODE_TIMEOUT_MS?: string;

  // ---- bindings ----
  /** Worker Loader binding used by `@cloudflare/shell`'s codemode sandbox. */
  LOADER: WorkerLoader;
  /** Per-env Hyperdrive Postgres pool (not currently consumed by any tool). */
  HYPERDRIVE: Hyperdrive;
  /** Per-env R2 bucket (not currently consumed by any tool). */
  BUCKET: R2Bucket;
  /** Per-env KV namespace (not currently consumed by any tool). */
  KV: KVNamespace;
  /** Producer for the shared work queue (not currently consumed by any tool). */
  MAIN_QUEUE: Queue<{ type: string; payload: unknown }>;

  // ---- secrets (string at runtime) ----
  /** Required: Anthropic API key for the chat agent's default model. */
  ANTHROPIC_API_KEY: string;
  /**
   * Shared secret that lets worker-app-1's cron relay start workflows
   * without a CF Access JWT (see `verifyInternalToken`). Optional: unset means
   * only Access-authenticated callers are admitted.
   */
  INTERNAL_TRIGGER_TOKEN?: string;
  /** Optional — when set, the WebSearch tool is wired into the chat agent. */
  BRAVE_SEARCH_API_KEY?: string;
  /** Observability secret — telemetry export is disabled unless set. */
  CORALOGIX_SEND_DATA_KEY?: string;
}
