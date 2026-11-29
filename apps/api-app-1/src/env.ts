/**
 * TypeScript binding + variable surface for this Worker.
 *
 * Every entry under `vars` / `kv_namespaces` / `r2_buckets` / `queues` /
 * `hyperdrive` in `wrangler.jsonc` should be reflected here. Secrets uploaded
 * via `wrangler secret put` are typed as `string` and must be added here too —
 * otherwise `c.env.X` will surface as `unknown`.
 */

export type Env = {
  // -------------------------------------------------------------------------
  // Bindings
  // -------------------------------------------------------------------------
  HYPERDRIVE: Hyperdrive;
  BUCKET: R2Bucket;
  MAIN_QUEUE: Queue<QueueMessage>;
  KV: KVNamespace;

  // -------------------------------------------------------------------------
  // Vars (wrangler.jsonc → vars)
  // -------------------------------------------------------------------------
  CF_ACCESS_TEAM: string;
  CF_ACCESS_AUD: string;
  NODE_ENV: string;

  /** "dev" | "staging" | "prod" | preview slug — drives cx.application.name in @ice-nine/otel. */
  INFR_ENV?: 'dev' | 'staging' | 'prod' | `preview-${string}`;

  // Observability (wrangler.jsonc → vars). Optional: telemetry is a no-op
  // without CORALOGIX_SEND_DATA_KEY, so these are safe to leave unset.
  CORALOGIX_DOMAIN?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_TRACES_SAMPLE_RATE?: string;

  // -------------------------------------------------------------------------
  // Secrets (wrangler secret put)
  // -------------------------------------------------------------------------
  DESCOPE_PROJECT_ID: string;

  // Observability secret — telemetry export is disabled unless set.
  CORALOGIX_SEND_DATA_KEY?: string;

  // -------------------------------------------------------------------------
  // R2 / S3-API access for presigned URL signing.
  // The account ID is non-secret but bundled with secrets for convenience —
  // it's required to construct the R2 S3 endpoint hostname. The access key
  // pair must be issued from the Cloudflare dashboard (R2 → Manage R2 API
  // tokens) and pushed via `wrangler secret put`.
  // -------------------------------------------------------------------------
  CLOUDFLARE_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
};

/**
 * Identity payload pulled from a verified CF Access JWT.
 *
 * `groups` is mapped from a Descope-emitted custom claim (CF Access maps
 * `groups` from the IdP into `custom.groups`).
 */
export type CFAccessIdentity = {
  sub: string;
  email: string;
  groups: string[];
  raw: Record<string, unknown>;
};

/**
 * Hono variables — what middleware sets on the context.
 */
export type AppVariables = {
  user: CFAccessIdentity;
  requestId: string;
};

/**
 * Envelope for messages produced onto MAIN_QUEUE.
 *
 * Mirrors the AWS source's job-dispatch envelope (`{ __job, payload }`); the
 * consumer Worker (`apps/worker-app-1`) parses by `type` and dispatches.
 */
export type QueueMessage = {
  type: string;
  payload: unknown;
  meta?: { traceparent?: string; tracestate?: string; enqueuedAt?: string };
};

/**
 * Hono Bindings + Variables generic, used at every `new Hono<AppEnv>()` call
 * site so `c.env` and `c.var` are fully typed.
 */
export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};
