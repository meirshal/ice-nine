/// <reference types="@cloudflare/workers-types" />

// Bindings + vars surfaced on `env` for the web-app-1 Worker.
// Normally regenerated via `wrangler types` after editing `wrangler.jsonc`.
// Hand-maintained here so type-check passes without a running wrangler.
interface Env {
  // Workers Assets binding (static files in build/client)
  ASSETS: Fetcher;
  // Service binding → the api Worker
  API: Fetcher;
  // Service binding → the agent-1 Worker (internal; web proxies /agent + /workflows to it)
  AGENT_1: Fetcher;
  // Vars
  INFR_ENV: string;
  PUBLIC_API_URL: string;
  // CF Access — team domain (e.g. https://example.cloudflareaccess.com)
  CF_ACCESS_TEAM: string;
  // CF Access — application AUD tag
  CF_ACCESS_AUD: string;
  // Observability (wrangler.jsonc → vars). Optional: telemetry is a no-op
  // without CORALOGIX_SEND_DATA_KEY, so these are safe to leave unset.
  CORALOGIX_DOMAIN?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_TRACES_SAMPLE_RATE?: string;
  // Observability secret — telemetry export is disabled unless set.
  CORALOGIX_SEND_DATA_KEY?: string;
}
