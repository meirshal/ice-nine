/**
 * Annotation + dataset curation. Pure builders + a thin Prisma seeding helper.
 *
 * DEVIATION from the task brief: `seedGoldenFixtures` takes the already-parsed
 * fixture object (`GoldenFixtureFile`) instead of a `fixturePath` string, and
 * this module does NOT import `node:fs`. This package is imported by
 * `@ice-nine/agent-1` (via `turn.ts`) which ships as a Cloudflare Worker
 * bundle — pulling `node:fs` into `curation.ts` would drag a Node built-in
 * into that Worker bundle even though the Worker never calls
 * `seedGoldenFixtures`. The file read now happens in the caller
 * (`packages/dev-tools/src/commands/evals-seed.ts`), which is a pure Node CLI
 * context.
 */
import type { AgentMessage, ChatEpisodeInput, EpisodeInput, LlmMessage, WorkflowEpisodeInput, WorkspaceSeed } from './episode';
import { extractUserTextFromSlice, reassembleGroups, segmentPromptGroups, type ArchivedTurn } from './reassemble';

export interface ScoreCreate {
  targetType: 'trace';
  targetId: string;
  source: 'human';
  name: 'approval';
  value: number;
  correction: unknown | null;
  comment: string | null;
  createdBy: string;
}

const ACTION_VALUE = { approved: 1, edited: 0.5, rejected: 0 } as const;

export function buildAnnotation(input: {
  traceId: string;
  action: keyof typeof ACTION_VALUE;
  correction?: unknown;
  comment?: string;
  decidedBy: string;
}): ScoreCreate {
  if (input.action === 'edited' && input.correction === undefined) {
    throw new Error('edited annotation requires a correction payload');
  }
  return {
    targetType: 'trace',
    targetId: input.traceId,
    source: 'human',
    name: 'approval',
    value: ACTION_VALUE[input.action],
    correction: input.correction ?? null,
    comment: input.comment ?? null,
    createdBy: input.decidedBy,
  };
}

/** One archived turn row, as needed by `freezeEpisode`. */
export interface FreezeEpisodeTrace {
  id: string;
  inputMessages: LlmMessage[];
  outputMessages: AgentMessage[];
  createdAt: Date;
  model: string;
}

export interface FreezeEpisodeInput {
  kind: 'chat' | 'workflow';
  /** All traces for the session, ordered by `createdAt` ascending, including
   * the trigger trace itself. */
  traces: FreezeEpisodeTrace[];
  /** The trace whose turn is the replay's live starting point — for chat,
   * everything strictly before it becomes `history`; its own trailing user
   * message becomes `trigger.text`. */
  triggerTraceId: string;
  /** Human correction, if any. Wins over the trigger trace's recorded output
   * when present ("correction-wins"). */
  correction: unknown | null;
  workspaceSeed: WorkspaceSeed;
  /** Required for `kind: 'workflow'` — the workflow name + frozen trigger payload. */
  workflowMeta?: { workflow: string; payload: unknown };
}

export interface FrozenEpisode {
  input: EpisodeInput;
  expected: unknown;
  scoringMode: 'llmJudge' | 'exactMatch';
}

/**
 * Pure builder for an `EpisodeInput` + expected output. For
 * `kind: 'chat'`, resolves the trigger at PROMPT-GROUP granularity (see
 * `reassemble.ts`'s module docblock: one archive row is one LLM call, not
 * one user turn — a single prompt that triggers tool use spans several
 * rows). `history` is the reassembly of every COMPLETE prompt group
 * strictly before the trigger row's group (verbatim envelope copies +
 * default thinking-strip); `trigger.text` is the group's own new user
 * message text; `expected` (absent a correction) is the trigger group's
 * LAST row's `outputMessages` — the final answer of that tool loop, not
 * necessarily the specific row `triggerTraceId` happened to name. For
 * `kind: 'workflow'`, `workflowMeta` supplies the frozen `workflow` name +
 * `payload` directly (no history to reassemble — workflows start fresh)
 * and `expected` falls back to the trigger trace's own recorded output. In
 * both cases `expected` is the human `correction` when present
 * (correction-wins); it is kept verbatim (unstripped) — only `history` is
 * thinking-stripped.
 */
export function freezeEpisode(input: FreezeEpisodeInput): FrozenEpisode {
  const triggerTrace = input.traces.find((t) => t.id === input.triggerTraceId);
  if (!triggerTrace) {
    throw new Error(`freezeEpisode: triggerTraceId ${input.triggerTraceId} not found among traces`);
  }

  if (input.kind === 'chat') {
    const orderedRows: ArchivedTurn[] = [...input.traces]
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((t) => ({ id: t.id, inputMessages: t.inputMessages, outputMessages: t.outputMessages, createdAt: t.createdAt }));
    const { groups } = segmentPromptGroups(orderedRows);
    const triggerGroupIdx = groups.findIndex((g) => g.rows.some((r) => r.id === input.triggerTraceId));
    // triggerGroupIdx is guaranteed >= 0: triggerTrace was found above and
    // every row (including it) is placed into exactly one group.
    const triggerGroup = groups[triggerGroupIdx]!;
    const historyGroups = groups.slice(0, triggerGroupIdx);
    const { messages: history } = reassembleGroups(historyGroups);
    const triggerText = extractUserTextFromSlice(triggerGroup.newInputSlice);
    const lastGroupRow = triggerGroup.rows[triggerGroup.rows.length - 1]!;
    const expected = input.correction ?? lastGroupRow.outputMessages;

    const episodeInput: ChatEpisodeInput = {
      kind: 'chat',
      v: 2,
      history,
      trigger: { text: triggerText },
      model: triggerTrace.model,
      workspaceSeed: input.workspaceSeed,
    };
    return { input: episodeInput, expected, scoringMode: 'llmJudge' };
  }

  const expected = input.correction ?? triggerTrace.outputMessages;
  if (!input.workflowMeta) {
    throw new Error('freezeEpisode: kind "workflow" requires workflowMeta { workflow, payload }');
  }
  const episodeInput: WorkflowEpisodeInput = {
    kind: 'workflow',
    v: 2,
    workflow: input.workflowMeta.workflow,
    payload: input.workflowMeta.payload,
    model: triggerTrace.model,
    workspaceSeed: input.workspaceSeed,
  };
  return { input: episodeInput, expected, scoringMode: 'llmJudge' };
}

export interface GoldenFixtureFile {
  agentName: string;
  name: string;
  items: Array<{ input: object; expected: unknown; scoringMode: 'exactMatch' | 'llmJudge' }>;
}

/**
 * Upsert a golden dataset from an already-parsed fixture object. Returns
 * item count.
 *
 * RETIRE, don't delete: existing `active` items may already be referenced
 * by `eval_results` rows (FK `eval_results_item_id_fkey`), so a `deleteMany`
 * on re-seed fails. Instead this flips prior-generation items to `status:
 * 'retired'` (`updateMany`) before inserting the fresh generation
 * (`createMany`, defaults to `status: 'active'` per the Prisma schema) —
 * this also preserves eval history for the retired items, which a hard
 * delete would have destroyed regardless of the FK. `eval-run` only loads
 * `status: 'active'` items, so retired ones naturally drop out of future
 * runs without needing to be removed.
 */
type SeedPrisma = {
  dataset: { upsert: (args: never) => Promise<{ id: string }> };
  datasetItem: { updateMany: (args: never) => Promise<unknown>; createMany: (args: never) => Promise<unknown> };
  /** When present (real PrismaClient), retire+create run in one transaction
   * so a blip mid-seed cannot leave the dataset with zero active items. */
  $transaction?: <T>(fn: (tx: SeedPrisma) => Promise<T>) => Promise<T>;
};

async function seedGoldenFixturesBody(prisma: SeedPrisma, fixture: GoldenFixtureFile): Promise<number> {
  const dataset = await prisma.dataset.upsert({
    where: { agentName_tier_name: { agentName: fixture.agentName, tier: 'golden', name: fixture.name } },
    create: { agentName: fixture.agentName, tier: 'golden', name: fixture.name },
    update: { version: { increment: 1 } },
  } as never);
  await prisma.datasetItem.updateMany({
    where: { datasetId: dataset.id, status: 'active' },
    data: { status: 'retired' },
  } as never);
  await prisma.datasetItem.createMany({
    data: fixture.items.map((i) => ({ datasetId: dataset.id, ...i })),
  } as never);
  return fixture.items.length;
}

export async function seedGoldenFixtures(
  prisma: SeedPrisma,
  fixture: GoldenFixtureFile,
): Promise<number> {
  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction((tx) => seedGoldenFixturesBody(tx, fixture));
  }
  return seedGoldenFixturesBody(prisma, fixture);
}
