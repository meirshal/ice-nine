/**
 * Smoke tests for the agent-1 Worker entry (`src/app.ts`).
 *
 * Since the migration to `flue build --target cloudflare`, the Worker entry's
 * only jobs are:
 *   1. Default-export a Hono app with a `.fetch()` method.
 *   2. Mount Flue's HTTP/WS routing at `/agent` (web-app-1 proxies `/agent/*`
 *      through unchanged).
 *
 * Durable Object classes (`FlueRegistry`, `Chat`, `PeriodicSummaryWorkflow`)
 * now live in the Flue-generated entry at `dist/ice_nine_agent_1/index.js`,
 * not in `src/app.ts`. Verifying them would require booting workerd via
 * `@cloudflare/vitest-pool-workers`; the contract that matters at deploy
 * time is enforced by `wrangler deploy --dry-run` against the generated
 * wrangler.json, which CI runs.
 */
import { describe, expect, it } from 'vitest';
import app from '../src/app';

describe('agent-1 worker entry', () => {
  it('default-exports a Hono app with a fetch handler', () => {
    expect(app).toBeDefined();
    expect(typeof (app as unknown as { fetch: unknown }).fetch).toBe(
      'function',
    );
  });
});
