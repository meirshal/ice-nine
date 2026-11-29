/**
 * Periodic-summary workflow.
 *
 * Triggered through two paths:
 *   1. Direct HTTP: `POST /agent/workflows/periodic-summary` (manual / curl).
 *   2. Cron relay: scheduler → MAIN_QUEUE → worker-app-1's `agent-workflow-tick`
 *      job → agent-1 service binding (also hits the same workflow URL).
 *
 * The body input carries a `trigger` discriminator so the workflow can adapt
 * its prompt without changing the HTTP surface.
 *
 * --------------------------------------------------------------------------
 * Flue 0.9.2 API shape (verified against
 *   node_modules/@flue/runtime/dist/types-CEfuEx4p.d.mts):
 *
 *   type WorkflowRouteHandler = MiddlewareHandler                      // hono middleware
 *
 *   interface FlueContext<TPayload = any, TEnv = Record<string, any>> {
 *     readonly id: string;
 *     readonly payload: TPayload;                                      // NOT `input`
 *     readonly env: TEnv;
 *     readonly req: Request | undefined;
 *     readonly log: FlueLogger;
 *     init(agent, options?): Promise<FlueHarness>;
 *   }
 *
 *   interface FlueHarness {
 *     session(name?: string): Promise<FlueSession>;
 *     // ... + sessions, shell, fs
 *   }
 *
 *   interface FlueSession {
 *     prompt(text: string, options?): CallHandle<PromptResponse>;       // CallHandle is PromiseLike
 *     // ... + skill, task, shell, fs, compact, delete
 *   }
 *
 *   interface PromptResponse {
 *     text: string;                                                    // <-- the assistant text
 *     usage: PromptUsage;
 *     model: PromptModel;
 *   }
 *
 * Deviations from the M4 spec snippet:
 *   - The spec referenced `input` on FlueContext, but the actual field is
 *     `payload`. We destructure `payload` and alias it.
 *   - `session.prompt(...)` resolves to `PromptResponse` (an object with
 *     `.text` + `.usage` + `.model`), not a bare string. We read `.text`.
 *   - Sandbox is wired via the project-owned connector at
 *     `src/connectors/cloudflare-shell.ts` (`@cloudflare/shell`'s `Workspace`
 *     + `@cloudflare/codemode`'s `DynamicWorkerExecutor`). The workflow's
 *     inline agent uses the same factory as the chat agent, so both surfaces
 *     get the `code` tool + `state.*` workspace filesystem.
 *
 * --------------------------------------------------------------------------
 */
import { createAgent } from '@flue/runtime';
import type { FlueContext, WorkflowRouteHandler } from '@flue/runtime';
import { basicTools, webFetchTool } from '@ice-nine/agent-tools';
import { newSpanContext, resolveOtelConfig, TelemetryBuffer } from '@ice-nine/otel';
import { promptVersion } from '../observability';
import {
  getDefaultWorkspace,
  getShellSandbox,
  hydrateFromBucket,
} from '../connectors/cloudflare-shell';
import { verifyAccess, verifyInternalToken } from '../lib/access';
import type { Env } from '../env';

/**
 * Objects under this R2 prefix are copied into the workflow's workspace
 * before the agent runs (key `workspace-seed/notes/a.md` → workspace
 * `/notes/a.md`). Drop reference material into the bucket under this prefix
 * to give the periodic summary real content to work from.
 */
const SEED_PREFIX = 'workspace-seed/';

/** JSON body accepted by `POST /agent/workflows/periodic-summary`. */
export interface PeriodicSummaryInput {
  /** Distinguishes a manual HTTP poke from a scheduler-driven cron tick. */
  trigger: 'http' | 'cron';
  /** Arbitrary opaque payload propagated from the caller. */
  payload?: Record<string, unknown>;
}

/** Structured response returned by the workflow's `run` function. */
export interface PeriodicSummaryOutput {
  /** Assistant-generated summary text (or JSON-stringified fallback). */
  result: string;
  /** Wall-clock duration of the run, in milliseconds. */
  runDurationMs: number;
  /** Echo of the input trigger so callers can correlate. */
  trigger: 'http' | 'cron';
}

/**
 * HTTP route gate. Verifies the forwarded CF Access JWT before the
 * workflow runs. agent-1 has no public URL, but it must not trust its callers
 * blindly: the cron relay (scheduler → worker-app-1 → `AGENT_1` binding) and
 * the front-door proxy both forward the caller's CF Access JWT, so we verify
 * it here and 401 when it's missing / invalid.
 *
 * The cron relay has no user, so it can't carry a JWT. Instead worker-app-1
 * sends the shared `INTERNAL_TRIGGER_TOKEN` in the `x-internal-token` header,
 * which web-app-1 strips from every public request — so it can only come
 * from a Worker that holds the secret.
 */
export const route: WorkflowRouteHandler = async (c, next) => {
  const env = c.env as Env;
  if (verifyInternalToken(c.req.raw, env.INTERNAL_TRIGGER_TOKEN)) return next();
  const payload = await verifyAccess(c.req.raw, env);
  if (!payload) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  return next();
};

/**
 * Builds the periodic-summary agent config for a given `env` + workspace.
 * Extracted so eval-run can rebind BOTH `sandbox` and `tools` to an isolated
 * seeded replay workspace (fresh-review C1: overriding sandbox alone left
 * `basicTools` closed over `getDefaultWorkspace()`'s default namespace).
 * Production path below calls this with `getDefaultWorkspace()`.
 */
export function buildPeriodicSummaryConfig(env: Env, workspace: ReturnType<typeof getDefaultWorkspace>) {
  return {
    name: 'periodic-summary',
    description:
      'Produces a short periodic summary report. Used by both the cron relay and ad-hoc HTTP triggers.',
    model: 'anthropic/claude-sonnet-4-6',
    sandbox: getShellSandbox({ workspace, loader: env.LOADER }),
    tools: [
      ...Object.values(basicTools(workspace)),
      webFetchTool({ apiKey: env.ANTHROPIC_API_KEY }),
    ],
  };
}

/** Same `createAgent` shape used by `src/agents/chat.ts` (M3). */
const periodicSummaryAgent = createAgent<PeriodicSummaryInput, Env>(({ env }) =>
  buildPeriodicSummaryConfig(env, getDefaultWorkspace()),
);

/**
 * Workflow body.
 *
 * Flue wires this into a DO-backed run when `POST /agent/workflows/periodic-summary`
 * arrives. We:
 *   1. Initialize a single-shot agent harness (no persistent session needed),
 *   2. Ask it for a summary tuned to the trigger source,
 *   3. Return a structured `PeriodicSummaryOutput`.
 */
export async function run(
  ctx: FlueContext<PeriodicSummaryInput, Env>,
): Promise<PeriodicSummaryOutput> {
  const startedAt = Date.now();

  // The workflow DO has no ALS invocation (it isn't routed through the Hono
  // middleware in `src/app.ts`), so we resolve otel config and emit a
  // standalone run-level span explicitly, on both the success and error exit
  // paths below. See `src/observability.ts` for the equivalent HTTP/WS-path
  // GenAI span model.
  const otel = resolveOtelConfig({ ...ctx.env, OTEL_SERVICE_NAME: ctx.env?.OTEL_SERVICE_NAME ?? 'agent-1' });

  // `payload` is the inbound JSON body. The route handler above is a
  // pass-through, so we trust the caller's discriminator at this layer; the
  // worker-app-1 job validates with Zod before dispatching here.
  const input: PeriodicSummaryInput = ctx.payload ?? {
    trigger: 'http',
  };
  const trigger: 'http' | 'cron' = input.trigger === 'cron' ? 'cron' : 'http';

  ctx.log.info('periodic_summary.start', {
    runId: ctx.id,
    trigger,
  });

  try {
    // Replay convention (`@ice-nine/feedback-runtime` eval-run):
    // a replayed episode's `evalCtx.env` has `BUCKET` stripped, so this
    // guard is false during replay and live R2 hydration is skipped — the
    // workspace is pre-seeded from the episode's frozen `workspaceSeed`
    // BEFORE `run()` is called. Isolation does not come from this file:
    // production still uses `getDefaultWorkspace()`, but eval-run's wrapped
    // `evalCtx.init` overrides BOTH `sandbox` (`buildSandbox`) AND `tools`
    // (`buildTools` — rebuilt via `buildPeriodicSummaryConfig` against the
    // namespaced seed). Sandbox alone is insufficient: `basicTools` close
    // over the workspace at agent-init time.
    //
    // Seed the workspace from R2 before the agent runs. Guarded: unit tests
    // stub ctx without env, and a deploy without the BUCKET binding (or an
    // empty prefix) should degrade to an unhydrated workspace, not a failure.
    if (ctx.env?.BUCKET) {
      try {
        const seeded = await hydrateFromBucket(getDefaultWorkspace(), ctx.env.BUCKET, {
          prefix: SEED_PREFIX,
        });
        // seeded=0 usually means objects were uploaded without `--remote` (they
        // went to wrangler's local simulated R2) or the prefix doesn't match.
        ctx.log.info('periodic_summary.hydrated', {
          runId: ctx.id,
          prefix: SEED_PREFIX,
          seeded,
        });
      } catch (err) {
        ctx.log.info('periodic_summary.hydrate_skipped', {
          runId: ctx.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const harness = await ctx.init(periodicSummaryAgent);
    const session = await harness.session();

    const prompt =
      trigger === 'cron'
        ? 'Produce a brief periodic summary report. This was triggered by the daily cron job. Return a 3-5 bullet summary of recent activity in the workspace.'
        : `Produce a one-off summary. HTTP trigger payload: ${JSON.stringify(
            input.payload ?? {},
          )}.`;

    // `session.prompt` returns a `CallHandle<PromptResponse>` — PromiseLike, so
    // it awaits cleanly. The resolved value has `.text` (assistant string),
    // `.usage` (tokens + cost), and `.model` (selected model id).
    const reply = await session.prompt(prompt);

    const runDurationMs = Date.now() - startedAt;

    ctx.log.info('periodic_summary.complete', {
      runId: ctx.id,
      trigger,
      runDurationMs,
      inputTokens: reply.usage.input,
      outputTokens: reply.usage.output,
      totalCost: reply.usage.cost.total,
    });

    if (otel.enabled) {
      const buffer = new TelemetryBuffer(otel);
      buffer.addSpan({
        name: 'workflow periodic-summary',
        kind: 'SERVER',
        context: newSpanContext(true),
        startTimeMs: startedAt,
        endTimeMs: Date.now(),
        status: 'OK',
        attributes: {
          'flue.run_id': ctx.id,
          'ice_nine.workflow.trigger': trigger,
          'gen_ai.agent.name': 'periodic-summary',
          'ice_nine.prompt_version': promptVersion('periodic-summary'),
        },
      });
      await buffer.flush();
    }

    return {
      result: reply.text,
      runDurationMs,
      trigger,
    };
  } catch (err) {
    if (otel.enabled) {
      const buffer = new TelemetryBuffer(otel);
      buffer.addSpan({
        name: 'workflow periodic-summary',
        kind: 'SERVER',
        context: newSpanContext(true),
        startTimeMs: startedAt,
        endTimeMs: Date.now(),
        status: 'ERROR',
        statusMessage: err instanceof Error ? err.message : String(err),
        attributes: {
          'flue.run_id': ctx.id,
          'ice_nine.workflow.trigger': trigger,
          'gen_ai.agent.name': 'periodic-summary',
          'ice_nine.prompt_version': promptVersion('periodic-summary'),
        },
      });
      await buffer.flush();
    }
    throw err;
  }
}
