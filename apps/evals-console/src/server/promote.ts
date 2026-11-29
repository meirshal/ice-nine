/**
 * Pure builder for `POST /api/traces/:id/promote`. Kept
 * separate from `api.ts` so it's testable without mocking Prisma — `api.ts`
 * loads the archive rows + the sibling `WorkspaceSnapshot` and calls this;
 * this module only touches plain data (no I/O).
 */
import {
  freezeEpisode,
  segmentPromptGroups,
  type ArchivedTurn,
  type FreezeEpisodeTrace,
  type FrozenEpisode,
  type PromptGroup,
  type WorkspaceSeed,
} from '@ice-nine/feedback';

/** Thrown for request-shape problems that should surface as a 4xx from the API route. */
export class PromoteError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface PromoteSnapshot {
  files: WorkspaceSeed['files'];
  totalBytes: number;
  truncated: boolean;
}

export interface PromoteSession {
  agentName: string;
  kind: 'chat' | 'workflow';
  /** `AgentSession.payload` — the workflow's frozen `run_start` payload.
   * Always null for chat sessions. */
  payload: unknown;
}

export interface PromoteContext {
  triggerTraceId: string;
  session: PromoteSession;
  /** All the session's traces up to and including the trigger trace,
   * ordered by `createdAt` ascending. */
  traces: FreezeEpisodeTrace[];
  /** Latest correction-bearing Score for the trigger trace, if any. */
  correction: unknown | null;
  /** Workspace seed from archive: chat = T-1 snapshot; workflow = earliest
   * session snapshot. `null` → empty seed + warning. */
  snapshot: PromoteSnapshot | null;
}

export interface PromoteResult {
  frozen: FrozenEpisode;
  warnings: string[];
}

const EMPTY_WORKSPACE_SEED: WorkspaceSeed = { files: {}, totalBytes: 0 };

function toArchivedTurns(traces: FreezeEpisodeTrace[]): ArchivedTurn[] {
  return [...traces]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((t) => ({ id: t.id, inputMessages: t.inputMessages, outputMessages: t.outputMessages, createdAt: t.createdAt }));
}

/**
 * Locates the prompt group the trigger trace belongs to. Exposed so callers can find
 * the group's first row (the T-1 `WorkspaceSnapshot` boundary) before
 * `buildPromoteResponse` is invoked.
 */
export function findTriggerPromptGroup(traces: FreezeEpisodeTrace[], triggerTraceId: string): PromptGroup | undefined {
  const { groups } = segmentPromptGroups(toArchivedTurns(traces));
  return groups.find((g) => g.rows.some((r) => r.id === triggerTraceId));
}

function assistantStopReason(outputMessages: unknown): unknown {
  if (!Array.isArray(outputMessages)) return undefined;
  const assistant = outputMessages.find(
    (m): m is { role: string; stopReason?: unknown } => !!m && typeof m === 'object' && (m as { role?: unknown }).role === 'assistant',
  );
  return assistant?.stopReason;
}

/**
 * Builds the frozen episode + warnings for a promote request (pure, no I/O).
 *
 * - `kind: 'workflow'` throws `PromoteError(422, ...)` when
 *   `session.payload` is null/undefined (nothing to freeze).
 * - Either kind with `snapshot: null` seeds an empty workspace and returns
 *   a warning (chat: no T-1 snapshot; workflow: no session snapshot).
 * - Either kind warns when the trigger prompt group's last row ends with
 *   an assistant message whose `stopReason` is `'toolUse'` — the archive
 *   was cut off mid tool-loop, so `expected` may be an incomplete,
 *   toolCall-bearing turn rather than a final answer.
 */
export function buildPromoteResponse(ctx: PromoteContext): PromoteResult {
  const warnings: string[] = [];

  const triggerGroup = findTriggerPromptGroup(ctx.traces, ctx.triggerTraceId);
  const lastGroupRow = triggerGroup?.rows[triggerGroup.rows.length - 1];
  if (lastGroupRow && assistantStopReason(lastGroupRow.outputMessages) === 'toolUse') {
    warnings.push(
      'the trigger prompt group ends mid tool-loop (stopReason: "toolUse") — "expected" may be an incomplete, toolCall-bearing turn rather than a final answer',
    );
  }

  let workspaceSeed: WorkspaceSeed;
  if (ctx.snapshot) {
    workspaceSeed = {
      files: ctx.snapshot.files as WorkspaceSeed['files'],
      totalBytes: ctx.snapshot.totalBytes,
      ...(ctx.snapshot.truncated ? { truncated: true } : {}),
    };
  } else {
    workspaceSeed = EMPTY_WORKSPACE_SEED;
    warnings.push(
      ctx.session.kind === 'workflow'
        ? 'no workspace snapshot found for this workflow session; seeded with an empty workspace (archive may predate workflow snapshots, or the workspace was empty)'
        : 'no workspace snapshot found before the trigger turn; seeded with an empty workspace (T-1 semantics unavailable — likely the session\'s first turn)',
    );
  }

  if (ctx.session.kind === 'workflow') {
    if (ctx.session.payload === null || ctx.session.payload === undefined) {
      throw new PromoteError(422, 'promote: workflow session has no recorded payload to freeze (AgentSession.payload is null)');
    }
    const frozen = freezeEpisode({
      kind: 'workflow',
      traces: ctx.traces,
      triggerTraceId: ctx.triggerTraceId,
      correction: ctx.correction,
      workspaceSeed,
      workflowMeta: { workflow: ctx.session.agentName, payload: ctx.session.payload },
    });
    return { frozen, warnings };
  }

  const frozen = freezeEpisode({
    kind: 'chat',
    traces: ctx.traces,
    triggerTraceId: ctx.triggerTraceId,
    correction: ctx.correction,
    workspaceSeed,
  });
  return { frozen, warnings };
}
