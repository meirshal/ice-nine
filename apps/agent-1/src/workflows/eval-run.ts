// eval-run workflow — the harness lives in @ice-nine/feedback-runtime
//; this file just injects agent-1's own agent-versions.json
// and re-exports `route` + `run` in the shape Flue's static scan expects
// (a literal `export const route` / `export async function run`). See that
// package's src/eval-run.ts for the full doc comment + invariants.
//
// Registers agent-1's REAL chat agent + `periodic-summary`
// workflow so eval-run replays actual production behavior, not a stub.
//   - `chatAgent.build` is `buildChatAgentConfig` with interactive tools
//     stripped (`AskUserQuestion` has no human in the eval loop).
//   - `workflows['periodic-summary'].run` is the app's actual `run(ctx)`.
//   - `buildSandbox` + `buildTools` both rebind against the isolated seeded
//     workspace (fresh-review C1: tools must not stay closed over
//     `getDefaultWorkspace()`).
import type { FlueContext, WorkflowRouteHandler } from '@flue/runtime';
import { createEvalRunWorkflow, type EvalRunInput, type EvalRunOutput } from '@ice-nine/feedback-runtime';
import { buildChatAgentConfig } from '../agents/chat';
import {
  buildPeriodicSummaryConfig,
  run as periodicSummaryRun,
  type PeriodicSummaryInput,
} from './periodic-summary';
import {
  buildOrderExtractionConfig,
  run as orderExtractionRun,
  type OrderExtractionInput,
} from './order-extraction';
import versions from '../generated/agent-versions.json';
import type { Env } from '../env';

/** Chat eval config: production palette minus interactive tools. */
function buildChatEvalConfig(env: Env, workspace: Parameters<typeof buildChatAgentConfig>[1]) {
  const config = buildChatAgentConfig(env, workspace);
  return {
    ...config,
    tools: (config.tools ?? []).filter((t) => {
      const name = (t as { name?: string }).name;
      return name !== 'AskUserQuestion';
    }),
  };
}

/**
 * order-extraction registration. Exported for tests.
 *
 * Replayed runs must never reach the human review gate: stripping HYPERDRIVE
 * from the wrapped ctx turns the ExtractionReview write into its documented
 * no-op path (`reviewId: null`). BUCKET is already stripped by the harness
 * itself, and the workflow's pre-steps are existence-gated, so the frozen
 * `workspaceSeed` files always win over live seeding.
 *
 * Workspace seam (live-caught on preview, first eval-run of a PROMOTED
 * episode): the harness rebinds the agent's sandbox+tools to an isolated
 * replay workspace via the build hooks below, but `run(ctx)`'s own
 * pre-steps would otherwise write to `getDefaultWorkspace()` — the
 * EVAL-RUN DO's workspace, not the replay one. An empty-`workspaceSeed`
 * episode then seeded fixtures into the wrong filesystem and the agent saw
 * an empty workspace. The build hooks are invoked (per episode, before
 * `run`) with the isolated workspace, so we capture it and hand it to
 * `run()` as its workspace dep.
 *
 * The capture is a single slot, CONSUMED (cleared) by `run()` (fresh-eyes
 * F2): a stale value can never leak into a later episode, and a `run()`
 * with no preceding build call fails loud instead of silently reusing the
 * previous episode's filesystem. The remaining constraint — episodes
 * within one eval-run replay sequentially (the harness loops), and
 * build→run pairs must not interleave across concurrently executing
 * eval-runs in the same isolate — holds today because each workflow run
 * gets its own DO; if the harness ever parallelizes episodes, it must
 * pass the workspace to `WorkflowRegistration.run` explicitly instead.
 */
export const orderExtractionRegistration = (() => {
  let replayWorkspace: Parameters<typeof buildOrderExtractionConfig>[1] | undefined;
  return {
    run: (ctx: FlueContext<unknown, Env>) => {
      const workspace = replayWorkspace;
      replayWorkspace = undefined; // consume: stale reuse is worse than failing
      if (!workspace) {
        throw new Error(
          'order-extraction replay: no workspace captured — buildSandbox/buildTools must run before run()',
        );
      }
      return orderExtractionRun(
        {
          ...ctx,
          env: { ...ctx.env, HYPERDRIVE: undefined },
          init: ctx.init.bind(ctx),
        } as unknown as FlueContext<OrderExtractionInput, Env>,
        { workspace },
      );
    },
    buildSandbox: (workspace: Parameters<typeof buildOrderExtractionConfig>[1], env: Env) => {
      replayWorkspace = workspace;
      return buildOrderExtractionConfig(env, workspace).sandbox;
    },
    buildTools: (workspace: Parameters<typeof buildOrderExtractionConfig>[1], env: Env) => {
      replayWorkspace = workspace;
      return buildOrderExtractionConfig(env, workspace).tools;
    },
  };
})();

const wf = createEvalRunWorkflow<Env>({
  versions,
  chatAgent: { build: buildChatEvalConfig },
  workflows: {
    'periodic-summary': {
      // `WorkflowRegistration.run` is typed `(ctx: FlueContext<unknown,
      // TEnv>) => Promise<unknown>` (feedback-runtime is app-agnostic — it
      // can't know each workflow's specific payload/output shape).
      // `periodicSummaryRun`'s real signature is narrower
      // (`FlueContext<PeriodicSummaryInput, Env>`); the eval-run harness
      // always calls this with the frozen episode's `payload` already
      // shaped like `PeriodicSummaryInput` (that's what `freezeEpisode`
      // captured it from), so the cast is safe at the call boundary.
      run: (ctx: FlueContext<unknown, Env>) =>
        periodicSummaryRun(ctx as FlueContext<PeriodicSummaryInput, Env>),
      buildSandbox: (workspace, env) => buildPeriodicSummaryConfig(env, workspace).sandbox,
      buildTools: (workspace, env) => buildPeriodicSummaryConfig(env, workspace).tools,
    },
    'order-extraction': orderExtractionRegistration,
  },
});

export type { EvalRunInput, EvalRunOutput };

export const route: WorkflowRouteHandler = (c, next) => wf.route(c, next);

export async function run(
  ctx: Parameters<typeof wf.run>[0],
): Promise<EvalRunOutput> {
  return wf.run(ctx);
}
