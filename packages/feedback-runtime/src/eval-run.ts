/**
 * eval-run workflow — replays FULL EPISODES (agentic chat
 * sessions and durable workflow runs) against the CURRENT agent config and
 * scores quality (exactMatch | typed-result judge) + cost (token usage).
 * Triggered manually or from a PR via POST /agent/workflows/eval-run — there
 * is no cron/scheduler wiring for this workflow (unlike `periodic-summary`).
 *
 * This is the T3 rewrite of the v1 "flatten to one prompt" replay
 *. The per-item core is
 * now: normalize the frozen `EpisodeInput`, build an isolated namespaced
 * workspace seeded from the episode, run the CURRENT agent's REAL harness
 * (full multi-turn tool loop, for chat episodes) or the app's REAL
 * `run(ctx)` (for workflow episodes), score the FINAL output, and tear
 * everything down. See replay.ts (T2) / workspace.ts (T2) / db-isolation.ts
 * (T2) / judge-runtime.ts (T2) for the pieces this file wires together.
 *
 * --------------------------------------------------------------------------
 * Factory signature: `createEvalRunWorkflow({ versions,
 * chatAgent?, workflows? })`. `chatAgent`/`workflows` are OPTIONAL so this
 * package's own build/tests never require them, and so agent-1's glue
 * (`apps/agent-1/src/workflows/eval-run.ts`, `createEvalRunWorkflow<Env>({
 * versions })`) keeps compiling unmodified until T5 wires the real
 * registrations. Degradation when an episode's kind has no registration:
 * `chat-agent-not-registered` / `workflow-not-registered` — recorded as a
 * failed item (zero-score `EvalResult` + `Score`), same as any other
 * replay-time error, batch continues.
 *
 * Registration shapes deviate slightly from the plan's bare-function sketch
 * (`chatAgent: (env, workspace) => AgentRuntimeConfig`) to carry the
 * `needsDb` flag alongside the builder:
 * `chatAgent: { build: (env, workspace) => AgentRuntimeConfig, needsDb? }`.
 * `workflows[name]` similarly carries
 * `{ run, needsDb?, buildSandbox?, buildTools? }` — both build hooks are
 * documented on `WorkflowRegistration` below.
 *
 * Chat vs. workflow sandbox/tool override asymmetry (deliberate):
 *   - Chat: `chatAgent.build(env, replayWorkspace)` is handed the REPLAY
 *     workspace directly (mirrors agent-1's `buildChatAgentConfig(env,
 *     workspace)`, T5) — the returned `AgentRuntimeConfig.sandbox` AND
 *     `tools` are already bound to the isolated workspace.
 *     `wrapAgentForReplay` only needs to override `persist`.
 *   - Workflow: the app's own `run(ctx)` builds its agent internally,
 *     closing over `getDefaultWorkspace()` (the LIVE, non-namespaced
 *     workspace of whichever DO is running). We can't parameterize that
 *     from here, so `wrapAgentForReplay` overrides BOTH `sandbox` (via
 *     `buildSandbox`) AND `tools` (via `buildTools`). Sandbox alone is NOT
 *     enough: explicit tools (`Read`/`Write`/`Glob`/…) close over the
 *     workspace at agent-init time — overriding only the codemode sandbox
 *     leaves `basicTools` pointing at the default namespace while the seed
 *     lives in the namespaced replay workspace (fresh-review C1).
 *     Both hooks are OPTIONAL; omitted ⇒ that surface is not remapped.
 *
 * --------------------------------------------------------------------------
 * Workspace SQL source: `getCloudflareContext().storage.sql` from
 * `@flue/runtime/cloudflare` — the exact call
 * `apps/agent-1/src/connectors/cloudflare-shell.ts#getDefaultWorkspace`
 * makes. `runEpisode`'s default `getSql` (used when the config knob below
 * isn't supplied) reaches it via a DYNAMIC `import('@flue/runtime/cloudflare')`
 * rather than a static top-level one, because that module pulls in the
 * `cloudflare:workers` builtin — a static import would break loading this
 * file under plain-Node vitest (confirmed the hard way: "Only URLs with a
 * scheme in: file, data, and node are supported"), the same reason
 * `workspace.ts` (T2) isolates its `@cloudflare/shell` import to its own
 * file. `runEpisode` DOES expose an optional `getSql?: () => unknown |
 * Promise<unknown>` override (unlike the "no extra config knob" choice
 * floated in T2's report) — tests always supply it, so the dynamic import
 * never executes outside a real Cloudflare Worker.
 *
 * --------------------------------------------------------------------------
 * Per-episode timeout: `EVAL_EPISODE_TIMEOUT_MS` (default
 * 180_000). Chat episodes pass `AbortSignal.timeout(ms)` straight into
 * `session.prompt()` (`PromptOptions.signal`) — Flue rejects the call handle
 * cleanly. Workflow episodes have no such hook (`run(ctx)`'s signature takes
 * no signal), so the timeout is enforced by racing `registration.run(evalCtx)`
 * against a timer promise; on timeout the item is recorded failed
 * (`replay-timeout`) and the batch continues, but — as the plan states
 * plainly — "the abandoned run may continue burning tokens until its own
 * completion, bounded by the workflow's own behavior." Not mitigated
 * further this task.
 *
 * DB isolation: `transactionRollbackIsolation(prisma)` is
 * instantiated once per run (cheap, stateless until `acquire()`) and
 * `acquire()`/`release(false)` are called around an item's episode ONLY when
 * the registration that handled it declares `needsDb: true` (default
 * false — today's template tools are workspace-only, so this is a no-op in
 * practice; the seam exists for client apps with Prisma-backed tools).
 * There is no template tool that accepts an injected DB handle yet, so
 * `dbHandle.db` is acquired/released but not threaded anywhere further —
 * that requires the "client apps whose tools take a DB handle receive `db`
 * through the replay tool-factory injection point" refactor the plan
 * explicitly defers past this task.
 *
 * --------------------------------------------------------------------------
 * Side-effect scope of a replayed workflow: ONLY `BUCKET` is stubbed out
 * (`env: { ...env, BUCKET: undefined }` below) — every other binding
 * (`MAIN_QUEUE`, `KV`, `HYPERDRIVE`, etc.) is passed through LIVE. A
 * replayed workflow that enqueues onto `MAIN_QUEUE`, writes to `KV`, or
 * otherwise reaches a real external system will actually do so during eval.
 * Keep workflows you intend to make replayable free of side-effecting
 * bindings, or strip/stub them yourself via the wrapped context when
 * registering the workflow (`WorkflowRegistration`, above) — this file does
 * not do it for you beyond `BUCKET`.
 * --------------------------------------------------------------------------
 */
import { createAgent } from '@flue/runtime';
import type {
  AgentRuntimeConfig, FlueContext, FlueHarness, WorkflowRouteHandler,
} from '@flue/runtime';
import { createPrismaClient, type DbEnv, type PrismaClient } from '@ice-nine/database';
import {
  exactMatchScore, isMessageEnvelopeArray, JUDGE_MODEL, normalizeEpisodeInput, normalizeJson, normalizeJudgeExpectedText,
  type EpisodeInput,
} from '@ice-nine/feedback';
import { newSpanContext, resolveOtelConfig, TelemetryBuffer, type OtelEnv } from '@ice-nine/otel';
import type { Workspace } from '@cloudflare/shell';
import {
  buildSessionData, createPreloadedStore, prepareChatReplay, usageFromSavedStore, wrapAgentForReplay,
} from './replay';
import { makeReplayWorkspace, sanitizeNamespace } from './workspace';
import { transactionRollbackIsolation, type DbIsolationHandle } from './db-isolation';
import { judgeEpisode, type JudgeSession } from './judge-runtime';
import { verifyAccess, type AccessEnv } from './access';

export interface EvalRunInput {
  trigger: 'cron' | 'pr' | 'manual';
  gitRef?: string;
}

export interface EvalRunOutput {
  evalRunId: string;
  cases: number;
  passed: number;
  meanQuality: number;
  tokensTotal: number;
  skipped: number; // budget-capped
  failed: number; // replay/scoring threw
}

/** Env subset `createEvalRunWorkflow`'s `route`/`run` need — any app's real `Env` satisfies this structurally. */
export interface EvalRunEnv extends AccessEnv, DbEnv, OtelEnv {
  EVAL_MAX_CASES?: string;
  EVAL_TOKEN_BUDGET?: string;
  /** Per-episode wall-clock budget (ms). See module doc above. Default 180000. */
  EVAL_EPISODE_TIMEOUT_MS?: string;
}

const PASS_THRESHOLD = 0.7;
const DEFAULT_REPLAY_MODEL = 'anthropic/claude-sonnet-4-5';
const DEFAULT_EPISODE_TIMEOUT_MS = 180_000;

/** Registers the app's real chat agent for replay. `build` mirrors
 * `apps/agent-1/src/agents/chat.ts`'s (T5) `buildChatAgentConfig(env,
 * workspace): AgentRuntimeConfig` — called with the ISOLATED replay
 * workspace, so its returned `sandbox` is already correctly scoped; only
 * `persist` gets overridden by the replay wrapper (preloaded history). */
export interface ChatAgentRegistration<TEnv> {
  build: (env: TEnv, workspace: Workspace) => AgentRuntimeConfig;
  /** Default false. See module doc's "DB isolation" section. */
  needsDb?: boolean;
}

/** Registers one of the app's real workflows for replay. `run`
 * is the app's actual `run(ctx)` export (e.g.
 * `apps/agent-1/src/workflows/periodic-summary.ts#run`) — re-implementing
 * the loop is rejected by the plan as guaranteed to drift from production. */
export interface WorkflowRegistration<TEnv> {
  run: (ctx: FlueContext<unknown, TEnv>) => Promise<unknown>;
  /** Optional: builds a `SandboxFactory` bound to the given (isolated,
   * seeded) replay workspace, overriding whatever sandbox the workflow's own
   * agent initializer would otherwise bind. See module doc's "Chat vs.
   * workflow sandbox/tool override asymmetry". Omitted ⇒ sandbox isolation
   * is not enforced for this workflow's replay. */
  buildSandbox?: (workspace: Workspace, env: TEnv) => AgentRuntimeConfig['sandbox'];
  /** Optional: rebuilds the explicit tool palette against the isolated
   * seeded workspace. Required for tools that close over a Workspace at
   * construction time (`basicTools(workspace)`). Without this, only the
   * codemode `code` tool (sandbox path) sees the seed. */
  buildTools?: (workspace: Workspace, env: TEnv) => AgentRuntimeConfig['tools'];
  /** Default false. See module doc's "DB isolation" section. */
  needsDb?: boolean;
}

export interface CreateEvalRunWorkflowConfig<TEnv> {
  versions: Record<string, string>;
  /** Optional. Absent ⇒ every chat episode fails with
   * `chat-agent-not-registered`. */
  chatAgent?: ChatAgentRegistration<TEnv>;
  /** Optional, keyed by `EpisodeInput.workflow` (e.g. `'periodic-summary'`).
   * Absent / missing key ⇒ that episode fails with `workflow-not-registered`. */
  workflows?: Record<string, WorkflowRegistration<TEnv>>;
}

/** Thrown for the two "nothing registered to run this episode" cases (plan
 * task brief item 1). Caught by the per-item try/catch same as any other
 * replay error — the message becomes the `Score.comment` suffix. */
class ReplayDispatchError extends Error {}

/** Thrown when a workflow episode's `run(ctx)` doesn't resolve before
 * `EVAL_EPISODE_TIMEOUT_MS`. Chat episodes use `PromptOptions.signal`
 * instead (Flue rejects the call handle itself with an `AbortError`) — this
 * class exists only for the workflow race path. */
class ReplayTimeoutError extends Error {
  constructor() {
    super('replay-timeout');
  }
}

/** `{ text }` for chat episodes (final assistant text); `{ data }` for
 * workflow episodes (the workflow's structured return value). */
export type EpisodeOutput = { text: string } | { data: unknown };

function outputActual(output: EpisodeOutput): unknown {
  return 'text' in output ? output.text : output.data;
}

/**
 * Pure scoring for one replayed episode. Exported for tests: given a
 * DatasetItem-shaped record and the replayed output ({ text } | { data }),
 * produces the `{ value, notes, pass }` shape without touching
 * Prisma. The judge callback (when supplied) is expected to be
 * `judgeEpisode` bound to a live judge session — kept as an injected
 * function so this stays testable without a real Flue harness.
 */
export async function scoreCase(
  item: { expected: unknown; scoringMode: 'exactMatch' | 'llmJudge' },
  output: EpisodeOutput,
  judge?: (expected: unknown, actual: unknown) => Promise<{ score: number; notes: string }>,
): Promise<{ value: number; notes: string; pass: boolean }> {
  const actual = outputActual(output);
  let value: number;
  let notes = '';
  if (item.scoringMode === 'exactMatch') {
    // Same normalization concern as the judge path below: `expected` may
    // still be the raw archived message-envelope array (or a human-correction
    // object) rather than plain text, so `{ text }` outputs must normalize it
    // before the literal comparison or the score silently zeros out.
    const exactExpected = 'text' in output ? normalizeJudgeExpectedText(item.expected) : item.expected;
    value = exactMatchScore(exactExpected, actual);
  } else if (judge) {
    try {
      // Judge inputs must be LIKE-FOR-LIKE (text vs text, or canonical-JSON
      // vs canonical-JSON) — live-caught defect. `{ text }` outputs
      // (chat episodes) are plain strings; `expected` may still be the raw
      // archived message-envelope array (or a human-correction object), so
      // normalize it to comparable plain text before it reaches the judge
      // prompt. `{ data }` outputs (workflow episodes): a hand-authored
      // expected is already JSON-shaped (canonicalize, key-sorted) — but an
      // ARCHIVE-PROMOTED workflow episode's expected is a raw envelope
      // array (freezeEpisode freezes triggerTrace.outputMessages verbatim),
      // which must be collapsed to its assistant text like the chat path or
      // the judge compares an envelope array against the workflow's
      // structured return (live-confirmed 0.32 score noise, round 2).
      const judgeExpected = 'text' in output
        ? normalizeJudgeExpectedText(item.expected)
        : isMessageEnvelopeArray(item.expected)
          ? normalizeJudgeExpectedText(item.expected)
          : normalizeJson(item.expected);
      const judgeActual = 'text' in output ? actual : normalizeJson(actual);
      const judged = await judge(judgeExpected, judgeActual);
      value = judged.score;
      notes = judged.notes;
    } catch (err) {
      value = 0;
      notes = `judge-error: ${err instanceof Error ? err.message : String(err)}`;
    }
  } else {
    value = 0;
    notes = 'judge-error: no judge callback supplied';
  }
  return { value, notes, pass: value >= PASS_THRESHOLD };
}

function usageOf(reply: { usage?: { input?: number; output?: number } } | undefined): number {
  if (!reply?.usage) return 0;
  return (reply.usage.input ?? 0) + (reply.usage.output ?? 0);
}

/** Extract tokensIn/tokensOut from a reply's usage. */
function usageOfDetailed(reply: { usage?: { input?: number; output?: number } } | undefined): { tokensIn: number; tokensOut: number } {
  if (!reply?.usage) return { tokensIn: 0, tokensOut: 0 };
  return {
    tokensIn: reply.usage.input ?? 0,
    tokensOut: reply.usage.output ?? 0,
  };
}

/** Best-effort token extraction from a workflow's structured return value —
 * workflows aren't required to surface usage (`periodic-summary`'s
 * `PeriodicSummaryOutput` doesn't), so this degrades to 0 when absent. */
function usageFromWorkflowOutput(output: unknown): number {
  if (!output || typeof output !== 'object') return 0;
  const usage = (output as { usage?: { input?: number; output?: number } }).usage;
  return usage ? usageOf({ usage }) : 0;
}

/** Best-effort tokensIn/tokensOut extraction from a workflow's structured return value. */
function usageFromWorkflowOutputDetailed(output: unknown): { tokensIn: number; tokensOut: number } {
  if (!output || typeof output !== 'object') return { tokensIn: 0, tokensOut: 0 };
  const usage = (output as { usage?: { input?: number; output?: number } }).usage;
  return usage ? usageOfDetailed({ usage }) : { tokensIn: 0, tokensOut: 0 };
}

/** Pure budget check: "checked *between* episodes; an in-flight
 * episode may overshoot by at most one episode cap." Exported so the
 * between-episode semantics are directly testable without a real Prisma
 * loop. */
export function budgetExceeded(tokensTotal: number, tokenBudget: number): boolean {
  return tokensTotal >= tokenBudget;
}

export type CaseTier = 'golden' | 'production';

export interface CaseCandidate {
  id: string;
  createdAt: Date;
  tier: CaseTier;
}

export interface CaseSelectionPlan {
  /** Selected item ids in execution order: golden (oldest-first) then
   * production (newest-first). */
  chosenIds: string[];
  goldenCount: number;
  productionCount: number;
  /** Active candidates NOT selected this run — must be logged, never silent. */
  truncated: number;
}

/**
 * Pure case-selection policy (fresh-review round 4). Golden items are the
 * regression anchor: ALL of them, oldest-first (stable ordering), up to the
 * cap. Remaining slots fill with production items NEWEST-first — the
 * opposite of the old global oldest-first, which silently starved every new
 * promotion once >maxCases items existed. Anything left over is reported as
 * `truncated` so the run loop can log it.
 */
export function planCaseSelection(candidates: CaseCandidate[], maxCases: number): CaseSelectionPlan {
  const golden = candidates
    .filter((c) => c.tier === 'golden')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .slice(0, maxCases);
  const production = candidates
    .filter((c) => c.tier !== 'golden')
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, Math.max(0, maxCases - golden.length));
  const chosen = [...golden, ...production];
  return {
    chosenIds: chosen.map((c) => c.id),
    goldenCount: golden.length,
    productionCount: production.length,
    truncated: candidates.length - chosen.length,
  };
}

/** NaN-safe env-var parsing (live-review finding): `Number('abc')` is NaN,
 * which either fails the run at the Prisma layer (`take: NaN`) or — worse —
 * silently DISABLES the token budget (`total >= NaN` is always false). A
 * malformed var falls back to the default, loudly. Exported for tests. */
export function parseBudgetInt(
  raw: string | undefined,
  fallback: number,
  name: string,
  log?: { info(message: string, attributes?: Record<string, unknown>): void },
): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    log?.info('eval_run.bad_env_var', { name, raw, fallback });
    return fallback;
  }
  return Math.floor(parsed);
}

/** Minimal init surface `runEpisode` needs — matches `FlueContext['init']`
 * structurally so tests can pass a stub without a real Flue harness/context. */
export type EpisodeInit<TEnv> = FlueContext<unknown, TEnv>['init'];

export interface RunEpisodeDeps<TEnv> {
  env: TEnv;
  /** The OUTER eval-run workflow's `ctx.init` (or a stub in tests). Chat
   * episodes call it once, directly, for their own harness; workflow
   * episodes call it indirectly, once per `evalCtx.init(...)` the app's
   * `run()` makes, via the wrapped `FlueContext` built below. */
  init: EpisodeInit<TEnv>;
  log: { info(message: string, attributes?: Record<string, unknown>): void };
  evalRunId: string;
  itemId: string;
  episodeTimeoutMs: number;
  chatAgent?: ChatAgentRegistration<TEnv>;
  workflows?: Record<string, WorkflowRegistration<TEnv>>;
  dbIsolation: { acquire(): Promise<DbIsolationHandle> };
  /** Injectable for tests — defaults to the real `makeReplayWorkspace`. */
  createWorkspace?: typeof makeReplayWorkspace;
  /** Injectable for tests — defaults to `getCloudflareContext().storage.sql`
   * (see module doc's "Workspace SQL source"). Async because the default
   * implementation dynamically `import()`s `@flue/runtime/cloudflare` (which
   * pulls in the `cloudflare:workers` builtin) — a static top-level import
   * would break loading this module under plain-Node vitest, exactly the
   * problem `workspace.ts` sidesteps by isolating its `@cloudflare/shell`
   * import to its own file. */
  getSql?: () => unknown | Promise<unknown>;
}

export interface RunEpisodeResult {
  output: EpisodeOutput;
  tokensUsed: number;
  tokensIn: number;
  tokensOut: number;
  model: string;
}

/**
 * Executes ONE episode end-to-end: build the isolated seeded workspace,
 * dispatch to the chat harness or the registered workflow's real `run()`,
 * score-ready output extraction, and full teardown (sessions, workspace, DB
 * isolation) in a `finally` — success or failure. Exported (plan task brief
 * item 4) so dispatch/timeout/teardown are testable without a real Prisma
 * loop; `createEvalRunWorkflow`'s `run()` is the only production caller.
 */
export async function runEpisode<TEnv>(
  episode: EpisodeInput,
  deps: RunEpisodeDeps<TEnv>,
): Promise<RunEpisodeResult> {
  const {
    env, init, evalRunId, itemId, episodeTimeoutMs, chatAgent, workflows, dbIsolation,
  } = deps;
  const createWorkspace = deps.createWorkspace ?? makeReplayWorkspace;
  const getSql = deps.getSql ?? (async () => {
    const { getCloudflareContext } = await import('@flue/runtime/cloudflare');
    return getCloudflareContext().storage.sql;
  });

  let itemModel = 'model' in episode && episode.model ? episode.model : DEFAULT_REPLAY_MODEL;
  let tokensUsed = 0;
  let tokensIn = 0;
  let tokensOut = 0;

  let workspaceHandle: Awaited<ReturnType<typeof makeReplayWorkspace>> | undefined;
  let dbHandle: DbIsolationHandle | undefined;
  const chatSessionsToTeardown: { harness: FlueHarness; sessionName: string }[] = [];
  const workflowHarnessesToTeardown: FlueHarness[] = [];
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  try {
    const namespace = sanitizeNamespace([evalRunId, itemId]);
    workspaceHandle = await createWorkspace({
      sql: await getSql() as Parameters<typeof createWorkspace>[0]['sql'],
      namespace,
      seed: episode.workspaceSeed,
    });

    let output: EpisodeOutput;

    if (episode.kind === 'chat') {
      if (!chatAgent) {
        throw new ReplayDispatchError('chat-agent-not-registered');
      }
      if (chatAgent.needsDb) {
        dbHandle = await dbIsolation.acquire();
      }

      const prepared = prepareChatReplay(episode);
      itemModel = prepared.model;

      const agentConfig = chatAgent.build(env, workspaceHandle.workspace);
      const createdAgent = createAgent<unknown, TEnv>(() => agentConfig);
      const wrapped = wrapAgentForReplay(createdAgent, { persist: prepared.store });

      const harnessName = `replay-${itemId}`;
      const harness = await init(wrapped, { name: harnessName });
      const sessionName = 'replay';
      chatSessionsToTeardown.push({ harness, sessionName });

      const session = await harness.session(sessionName);
      const reply = await session.prompt(prepared.triggerText, {
        model: prepared.model,
        signal: AbortSignal.timeout(episodeTimeoutMs),
      });
      // Aggregate spend across EVERY LLM call of the episode from the
      // persisted session entries (a tool loop makes N calls; the final
      // reply's usage covers only the last). Fall back to reply-level usage
      // when the store saw no saves (stubbed harnesses in tests).
      const agg = usageFromSavedStore(prepared.store, prepared.preloadedCount);
      if (agg.calls > 0) {
        tokensUsed += agg.total;
        tokensIn = agg.tokensIn;
        tokensOut = agg.tokensOut;
      } else {
        tokensUsed += usageOf(reply);
        const detailed = usageOfDetailed(reply);
        tokensIn = detailed.tokensIn;
        tokensOut = detailed.tokensOut;
      }
      // reply.model is typed present but guard anyway — a missing model must
      // not downgrade a successful replay to replay-error.
      itemModel = reply.model?.provider && reply.model?.id
        ? `${reply.model.provider}/${reply.model.id}`
        : prepared.model;
      output = { text: reply.text };
    } else {
      const registration = workflows?.[episode.workflow];
      if (!registration) {
        throw new ReplayDispatchError('workflow-not-registered');
      }
      if (registration.needsDb) {
        dbHandle = await dbIsolation.acquire();
      }

      const freshStore = createPreloadedStore(buildSessionData([]));
      const sandboxOverride = registration.buildSandbox?.(workspaceHandle.workspace, env);
      const toolsOverride = registration.buildTools?.(workspaceHandle.workspace, env);

      const evalCtx: FlueContext<unknown, TEnv> = {
        id: `eval-${evalRunId}-${itemId}`,
        payload: episode.payload,
        env: { ...env, BUCKET: undefined } as TEnv,
        req: undefined,
        log: deps.log as FlueContext<unknown, TEnv>['log'],
        init: async (agent, opts) => {
          const name = `replay-${itemId}-${opts?.name ?? 'default'}`;
          const wrapped = wrapAgentForReplay(agent, {
            ...(sandboxOverride !== undefined ? { sandbox: sandboxOverride } : {}),
            ...(toolsOverride !== undefined ? { tools: toolsOverride } : {}),
            persist: freshStore,
          });
          const harness = await init(wrapped, { ...opts, name });
          workflowHarnessesToTeardown.push(harness);
          return harness;
        },
      };

      const timeout = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new ReplayTimeoutError()), episodeTimeoutMs);
      });
      // Kept a reference (not just raced) so the timeout path can DEFER
      // harness teardown until the abandoned run actually settles —
      // deleting its sessions while it still executes produced noisy
      // secondary errors (fresh-review round 4). The abandoned run itself
      // is NOT cancelled (run(ctx) takes no signal — documented overshoot).
      const runPromise = registration.run(evalCtx);
      runPromise.catch(() => {}); // avoid unhandled rejection if the race loses
      try {
        const result = await Promise.race([runPromise, timeout]);
        // Same aggregation as the chat path: every harness the workflow's
        // run() initialized shares freshStore (seeded empty → preloadedCount
        // 0), so its saved entries carry the real per-call usage — workflow
        // episodes previously reported 0 tokens unless the workflow's own
        // return value happened to surface usage.
        const agg = usageFromSavedStore(freshStore, 0);
        if (agg.calls > 0) {
          tokensUsed += agg.total;
          tokensIn = agg.tokensIn;
          tokensOut = agg.tokensOut;
        } else {
          tokensUsed += usageFromWorkflowOutput(result);
          const detailed = usageFromWorkflowOutputDetailed(result);
          tokensIn = detailed.tokensIn;
          tokensOut = detailed.tokensOut;
        }
        if (episode.model) itemModel = episode.model;
        output = { data: result };
      } catch (err) {
        if (err instanceof ReplayTimeoutError) {
          // Hand the abandoned run's harnesses out of the synchronous
          // teardown path: they're cleaned up (fire-and-forget) once the
          // run settles, so the still-executing workflow isn't ripped out
          // from under itself. The workspace/db teardown below still runs
          // now — those are safe to reclaim.
          const abandoned = workflowHarnessesToTeardown.splice(0);
          void runPromise
            .catch(() => {})
            .then(async () => {
              for (const harness of abandoned) {
                await harness.sessions.delete().catch(() => {});
              }
            });
        }
        throw err;
      } finally {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
      }
    }

    return { output, tokensUsed, tokensIn, tokensOut, model: itemModel };
  } finally {
    // Teardown always runs, success or failure — no cross-item contamination
    // even when a replay throws mid-episode.
    for (const { harness, sessionName } of chatSessionsToTeardown) {
      await harness.sessions.delete(sessionName).catch(() => {});
    }
    for (const harness of workflowHarnessesToTeardown) {
      await harness.sessions.delete().catch(() => {});
    }
    if (workspaceHandle) {
      await workspaceHandle.teardown().catch(() => {});
    }
    if (dbHandle) {
      await dbHandle.release(false).catch(() => {});
    }
  }
}

/**
 * Build the `eval-run` workflow's Flue route gate + run function, bound to
 * this app's `agentVersions` map, chat-agent registration, and workflow
 * registrations.
 */
export function createEvalRunWorkflow<TEnv extends EvalRunEnv = EvalRunEnv>(
  config: CreateEvalRunWorkflowConfig<TEnv>,
): { route: WorkflowRouteHandler; run: (ctx: FlueContext<EvalRunInput, TEnv>) => Promise<EvalRunOutput> } {
  const promptVersion = (name: string): string => config.versions[name] ?? 'unversioned';

  const route: WorkflowRouteHandler = async (c, next) => {
    const payload = await verifyAccess(c.req.raw, c.env as TEnv);
    if (!payload) return c.json({ error: 'unauthorized' }, 401);
    return next();
  };

  const judgeAgent = createAgent<unknown, TEnv>(() => ({
    name: 'eval-judge',
    description: 'Pinned quality judge.',
    model: JUDGE_MODEL,
    tools: [],
  }));

  async function run(ctx: FlueContext<EvalRunInput, TEnv>): Promise<EvalRunOutput> {
    const startedAt = Date.now();
    const otel = resolveOtelConfig({ ...ctx.env, OTEL_SERVICE_NAME: ctx.env?.OTEL_SERVICE_NAME ?? 'agent-1' });

    const input = ctx.payload ?? { trigger: 'manual' };
    const env = ctx.env;
    const maxCases = parseBudgetInt(env.EVAL_MAX_CASES, 50, 'EVAL_MAX_CASES', ctx.log);
    const tokenBudget = parseBudgetInt(env.EVAL_TOKEN_BUDGET, 500_000, 'EVAL_TOKEN_BUDGET', ctx.log);
    const episodeTimeoutMs = parseBudgetInt(
      env.EVAL_EPISODE_TIMEOUT_MS, DEFAULT_EPISODE_TIMEOUT_MS, 'EVAL_EPISODE_TIMEOUT_MS', ctx.log,
    );
    const prisma: PrismaClient = createPrismaClient(env);
    const dbIsolation = transactionRollbackIsolation(prisma, {
      timeoutMs: episodeTimeoutMs + 15_000,
    });

    let tokensTotal = 0;
    let passed = 0;
    let qualitySum = 0;
    let scored = 0;
    let skipped = 0;
    let failed = 0;

    try {
      // Case selection (fresh-review round 4 — the old oldest-first hard
      // `take` SILENTLY starved the newest promotions once the corpus
      // exceeded EVAL_MAX_CASES). Policy: golden items are the regression
      // anchor and are always selected (oldest-first, stable); remaining
      // slots go to production items NEWEST-first (a just-promoted case is
      // exactly the one the team wants replayed). Truncation is loud: the
      // dropped count is logged, never invisible. Metadata-only planning
      // query first (episode JSONB is heavy), then fetch the chosen rows.
      const candidates = await prisma.datasetItem.findMany({
        where: { status: 'active' },
        select: { id: true, createdAt: true, dataset: { select: { tier: true } } },
      });
      const plan = planCaseSelection(
        candidates.map((c) => ({ id: c.id, createdAt: c.createdAt, tier: c.dataset.tier as CaseTier })),
        maxCases,
      );
      if (plan.truncated > 0) {
        ctx.log.info('eval_run.selection_truncated', {
          runId: ctx.id, maxCases, truncated: plan.truncated,
          golden: plan.goldenCount, production: plan.productionCount,
        });
      }
      const chosenRows = await prisma.datasetItem.findMany({ where: { id: { in: plan.chosenIds } } });
      const rowById = new Map(chosenRows.map((r) => [r.id, r]));
      const items = plan.chosenIds
        .map((id) => rowById.get(id))
        .filter((r): r is NonNullable<typeof r> => r !== undefined);

      const evalRun = await prisma.evalRun.create({
        data: { trigger: input.trigger, gitRef: input.gitRef ?? promptVersion('chat') },
      });
      const evalRunId = evalRun.id;
      ctx.log.info('eval_run.start', {
        runId: ctx.id, evalRunId, cases: items.length,
        golden: plan.goldenCount, production: plan.productionCount, truncatedActive: plan.truncated,
      });

      const judgeHarness = await ctx.init(judgeAgent, { name: 'eval-judge' });

      for (const item of items) {
        if (budgetExceeded(tokensTotal, tokenBudget)) { skipped++; continue; }

        const judgeSessionName = `judge-${item.id}`;
        const scoringMode = item.scoringMode as 'exactMatch' | 'llmJudge';

        let itemModel = DEFAULT_REPLAY_MODEL;

        try {
          const episode: EpisodeInput = normalizeEpisodeInput(item.input);

          const { output, tokensUsed, tokensIn, tokensOut, model } = await runEpisode(episode, {
            env,
            init: ctx.init.bind(ctx),
            log: ctx.log,
            evalRunId,
            itemId: item.id,
            episodeTimeoutMs,
            chatAgent: config.chatAgent,
            workflows: config.workflows,
            dbIsolation,
          });
          tokensTotal += tokensUsed;
          itemModel = model;

          const judge = scoringMode === 'llmJudge'
            ? async (expected: unknown, actual: unknown) => {
                const openSession = async (name: string) =>
                  (await judgeHarness.session(name)) as unknown as JudgeSession;
                const judgeSession = await openSession(judgeSessionName);
                try {
                  const outcome = await judgeEpisode(
                    judgeSession,
                    expected,
                    actual,
                    {
                      // Fresh-review I3: give-up retry must not re-prompt the
                      // polluted session — delete + reopen under a distinct
                      // name so Flue starts a clean dialogue.
                      freshSession: async () => {
                        await judgeHarness.sessions.delete(judgeSessionName);
                        return openSession(`${judgeSessionName}-retry`);
                      },
                    },
                  );
                  // Judge spend counts against the run budget too —
                  // EVAL_TOKEN_BUDGET has always been documented as
                  // "replay + judge calls".
                  tokensTotal += outcome.tokensUsed;
                  return outcome;
                } finally {
                  await judgeHarness.sessions.delete(judgeSessionName);
                  await judgeHarness.sessions.delete(`${judgeSessionName}-retry`).catch(() => {});
                }
              }
            : undefined;

          const { value, notes, pass } = await scoreCase(
            { expected: item.expected, scoringMode },
            output,
            judge,
          );

          const result = await prisma.evalResult.upsert({
            where: { evalRunId_itemId: { evalRunId, itemId: item.id } },
            create: {
              evalRunId, itemId: item.id,
              output: output as never, tokensIn, tokensOut,
              model: itemModel, pass,
            },
            update: {},
          });
          await prisma.score.create({
            data: {
              targetType: 'evalResult', targetId: result.id,
              source: scoringMode === 'exactMatch' ? 'exactMatch' : 'llmJudge',
              name: 'quality', value, comment: notes || null, createdBy: 'eval-run',
            },
          });
          if (pass) passed++;
          qualitySum += value;
          scored++;
        } catch (err) {
          // A replay-time throw (unregistered episode kind, provider error,
          // timeout, ...) must not abort the whole batch — record the
          // failure as a zero-scored result and move on to the next item.
          failed++;
          const errMessage = err instanceof Error ? err.message : String(err);
          const result = await prisma.evalResult.upsert({
            where: { evalRunId_itemId: { evalRunId, itemId: item.id } },
            create: {
              evalRunId, itemId: item.id,
              output: { error: errMessage }, tokensIn: 0, tokensOut: 0,
              model: itemModel, pass: false,
            },
            update: {},
          });
          await prisma.score.create({
            data: {
              targetType: 'evalResult', targetId: result.id,
              source: scoringMode === 'exactMatch' ? 'exactMatch' : 'llmJudge',
              name: 'quality', value: 0, comment: `replay-error: ${errMessage}`, createdBy: 'eval-run',
            },
          });
          ctx.log.error('eval_run.item_failed', { runId: ctx.id, evalRunId, itemId: item.id, error: errMessage });
        }
      }

      await prisma.evalRun.update({ where: { id: evalRunId }, data: { completedAt: new Date() } });
      const out: EvalRunOutput = {
        evalRunId, cases: scored, passed,
        meanQuality: scored ? qualitySum / scored : 0, tokensTotal, skipped, failed,
      };
      ctx.log.info('eval_run.complete', { runId: ctx.id, ...out });

      if (otel.enabled) {
        const buffer = new TelemetryBuffer(otel);
        buffer.addSpan({
          name: 'workflow eval-run',
          kind: 'SERVER',
          context: newSpanContext(true),
          startTimeMs: startedAt,
          endTimeMs: Date.now(),
          status: 'OK',
          attributes: {
            'flue.run_id': ctx.id,
            'ice_nine.workflow.trigger': input.trigger,
            'gen_ai.agent.name': 'eval-run',
            'ice_nine.prompt_version': promptVersion('eval-run'),
          },
        });
        await buffer.flush();
      }

      return out;
    } catch (err) {
      if (otel.enabled) {
        const buffer = new TelemetryBuffer(otel);
        buffer.addSpan({
          name: 'workflow eval-run',
          kind: 'SERVER',
          context: newSpanContext(true),
          startTimeMs: startedAt,
          endTimeMs: Date.now(),
          status: 'ERROR',
          statusMessage: err instanceof Error ? err.message : String(err),
          attributes: {
            'flue.run_id': ctx.id,
            'ice_nine.workflow.trigger': input.trigger,
            'gen_ai.agent.name': 'eval-run',
            'ice_nine.prompt_version': promptVersion('eval-run'),
          },
        });
        await buffer.flush();
      }
      throw err;
    }
  }

  return { route, run };
}
