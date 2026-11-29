/**
 * History reassembly — pure data transformation, no Flue
 * dependency. Deliberately placed in the PURE `@ice-nine/feedback`
 * package rather than `feedback-runtime` (the plan's task list draws the
 * boundary the other way): building a `SessionData` entry chain out of an
 * `AgentMessage[]` needs `@flue/runtime`'s types and stays in
 * feedback-runtime (T2), but the reassembly ITSELF — walking archived turns
 * and producing an ordered, cleaned `AgentMessage[]` — touches nothing
 * Flue-specific and belongs with the rest of this package's pure episode
 * logic. feedback-runtime imports `reassembleEpisodeHistory` from here.
 *
 * IMPORTANT — one `AgentTrace` archive row is one LLM CALL, not one user
 * turn. A single user prompt that triggers tool use produces N rows: row
 * k's `inputMessages` is the full wire context so far, and only the FIRST
 * row of that loop carries a genuinely NEW user message; continuation
 * rows' new tail is `[assistant(toolCall), toolResult]` wire-echoes of the
 * PRIOR row's own outputs. Re-emitting a "trailing user message" per row
 * therefore duplicates the same user turn N times.
 *
 * The fix is delta-based PROMPT-GROUP segmentation (`segmentPromptGroups`):
 * each row's new input is `inputMessages.slice(prevRow.inputMessages.length)`
 * (the very first row's new input is all of it). A row STARTS a new prompt
 * group iff that delta contains a `role: 'user'` message; otherwise it's a
 * continuation of the current group's tool loop. Reassembled history is,
 * per group in order: the group's new user message(s) (from the first
 * row's delta, role 'user' only — the assistant/toolResult echoes in a
 * delta are DERIVED from outputs and are never re-emitted from inputs),
 * followed by the concatenation of ALL the group's rows' `outputMessages`
 * envelopes verbatim, subject to:
 *   - thinking-block policy: `thinking` content
 *     items (and their model-bound `thinkingSignature`) are removed from
 *     historical assistant messages; an assistant envelope whose content
 *     becomes empty after stripping (and dangling-toolCall pruning) is
 *     dropped entirely — an empty envelope carries no signal;
 *   - dangling toolCall pruning: an assistant `toolCall` content item with
 *     no matching `toolResult` message (by `toolCallId`) ANYWHERE in the
 *     group's concatenated outputs is dropped — a preloaded session must
 *     never contain an unanswered tool call, or the live loop has nothing
 *     to resume from. (Same-row pairing is the common case, but a result
 *     later in the same group also counts.)
 */
import type { AgentMessage, AssistantMessage, LlmMessage, ToolResultMessage, UserContent, UserMessage } from './episode';

export interface ArchivedTurn {
  /** Archive row id. Optional — only needed so callers (e.g. `freezeEpisode`)
   * can locate which prompt group a particular row belongs to. */
  id?: string;
  /** `turn_request.input.messages` — LLM wire-format context for the turn. */
  inputMessages: LlmMessage[];
  /** `[turn_end.message, ...turn_end.toolResults]` — verbatim AgentMessage envelopes. */
  outputMessages: AgentMessage[];
  createdAt: Date;
}

export interface ReassembleOptions {
  /** Strip `thinking` content items from historical assistant messages.
   * Defaults to `true` — the plan's recommended default policy. */
  stripThinking?: boolean;
}

export interface ReassembleResult {
  messages: AgentMessage[];
  /** Number of `thinking` content items actually removed. */
  strippedThinkingCount: number;
  /** Number of dangling `toolCall` content items pruned. */
  prunedToolCallCount: number;
  /** Defensive notes — e.g. a row whose `inputMessages` shrank vs. the
   * previous row (unexpected archive shape), which was conservatively
   * treated as starting a new prompt group. */
  warnings: string[];
}

/** One "prompt group": one genuinely new user turn plus every LLM call
 * (row) in the tool loop it triggered. */
export interface PromptGroup {
  /** Rows belonging to this group, in `createdAt` order. */
  rows: ArchivedTurn[];
  /** The new input messages introduced by the group's first row — either
   * the delta vs. the previous row's `inputMessages`, or (for the very
   * first row overall, or a defensive fallback) the row's full
   * `inputMessages`. Only `role: 'user'` entries here are ever emitted as
   * new user turns. */
  newInputSlice: LlmMessage[];
}

export interface SegmentResult {
  groups: PromptGroup[];
  warnings: string[];
}

/** Finds the trailing (i.e. newest) `role: 'user'` message in a turn's wire
 * context and returns its text content, or `null` if none is present. */
export function extractTrailingUserText(inputMessages: LlmMessage[]): string | null {
  for (let i = inputMessages.length - 1; i >= 0; i--) {
    const candidate = inputMessages[i];
    if (candidate && candidate.role === 'user') {
      return extractContentText(candidate.content);
    }
  }
  return null;
}

/** Extracts and joins the text of every `role: 'user'` message in a
 * message slice (used on a prompt group's `newInputSlice` to recover the
 * group's trigger text). */
export function extractUserTextFromSlice(messages: LlmMessage[]): string {
  return messages
    .filter((m) => m && m.role === 'user')
    .map((m) => extractContentText(m.content))
    .filter((t): t is string => t !== null)
    .join('\n');
}

function extractContentText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const text = content
      .filter((c): c is { type: 'text'; text: string } => !!c && typeof c === 'object' && (c as { type?: unknown }).type === 'text')
      .map((c) => c.text)
      .join('\n');
    return text || null;
  }
  return null;
}

/** Converts a wire-format `LlmMessage.content` into a `UserMessage.content`
 * value, or `null` if it isn't a recognizable string/array shape. */
function llmContentToUserContent(content: unknown): string | UserContent[] | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content as UserContent[];
  return null;
}

function stripThinkingContent(message: AssistantMessage): { message: AssistantMessage; removed: number } {
  const kept = message.content.filter((c) => c.type !== 'thinking');
  return { message: { ...message, content: kept }, removed: message.content.length - kept.length };
}

function pruneDanglingToolCalls(
  message: AssistantMessage,
  groupOutputs: AgentMessage[],
): { message: AssistantMessage; pruned: number } {
  const resultIds = new Set(
    groupOutputs
      .filter((m): m is ToolResultMessage => m.role === 'toolResult')
      .map((m) => m.toolCallId),
  );
  const kept = message.content.filter((c) => c.type !== 'toolCall' || resultIds.has(c.id));
  return { message: { ...message, content: kept }, pruned: message.content.length - kept.length };
}

/**
 * Segments already-`createdAt`-ordered archived rows into prompt groups
 * (see module docblock). Pure — does not build `AgentMessage[]`; that's
 * `reassembleGroups`'s job. Exposed so `freezeEpisode` can locate the
 * group a particular trigger row belongs to.
 */
export function segmentPromptGroups(ordered: ArchivedTurn[]): SegmentResult {
  const groups: PromptGroup[] = [];
  const warnings: string[] = [];
  let prevLength = 0;

  ordered.forEach((row, idx) => {
    let newInputSlice: LlmMessage[];
    let forceNewGroup = idx === 0;

    if (idx === 0) {
      newInputSlice = row.inputMessages;
    } else if (row.inputMessages.length < prevLength) {
      warnings.push(
        `segmentPromptGroups: row ${idx}${row.id ? ` (id=${row.id})` : ''} has inputMessages.length ` +
          `${row.inputMessages.length}, shorter than the previous row's ${prevLength}; the archive should ` +
          `grow monotonically within a session. Treating this row as starting a new prompt group defensively.`,
      );
      newInputSlice = row.inputMessages;
      forceNewGroup = true;
    } else {
      newInputSlice = row.inputMessages.slice(prevLength);
    }

    const hasNewUserMessage = newInputSlice.some((m) => m && m.role === 'user');

    if (forceNewGroup || hasNewUserMessage) {
      groups.push({ rows: [row], newInputSlice });
    } else {
      const current = groups[groups.length - 1];
      if (current) {
        current.rows.push(row);
      } else {
        // Defensive: idx === 0 always creates a group above, so this
        // shouldn't be reachable — but never drop a row silently.
        groups.push({ rows: [row], newInputSlice });
      }
    }

    prevLength = row.inputMessages.length;
  });

  return { groups, warnings };
}

/**
 * Builds the reassembled `AgentMessage[]` for an ordered list of prompt
 * groups: each group's new user message(s) followed by the concatenation
 * of all its rows' `outputMessages`, thinking-stripped and dangling-toolCall
 * pruned per the module docblock's policy.
 */
export function reassembleGroups(groups: PromptGroup[], options: ReassembleOptions = {}): ReassembleResult {
  const stripThinking = options.stripThinking ?? true;

  const messages: AgentMessage[] = [];
  let strippedThinkingCount = 0;
  let prunedToolCallCount = 0;

  for (const group of groups) {
    const firstRow = group.rows[0];
    for (const m of group.newInputSlice) {
      if (!m || m.role !== 'user') continue;
      const content = llmContentToUserContent(m.content);
      if (content === null) continue;
      const userMessage: UserMessage = {
        role: 'user',
        content,
        timestamp: firstRow?.createdAt.getTime(),
      };
      messages.push(userMessage);
    }

    // Dangling toolCall pruning sees the WHOLE GROUP's concatenated
    // outputs — a toolCall answered later in the same tool loop (not just
    // within its own row) must not be pruned.
    const groupOutputs = group.rows.flatMap((r) => r.outputMessages);

    for (const raw of groupOutputs) {
      if (raw.role === 'assistant') {
        let assistant = raw;
        if (stripThinking) {
          const stripped = stripThinkingContent(assistant);
          assistant = stripped.message;
          strippedThinkingCount += stripped.removed;
        }
        const pruned = pruneDanglingToolCalls(assistant, groupOutputs);
        assistant = pruned.message;
        prunedToolCallCount += pruned.pruned;
        if (assistant.content.length === 0) {
          // Empty envelope after stripping/pruning carries no signal.
          continue;
        }
        messages.push(assistant);
      } else {
        messages.push(raw);
      }
    }
  }

  return { messages, strippedThinkingCount, prunedToolCallCount, warnings: [] };
}

/**
 * Reassembles an ordered `AgentMessage[]` from archived turns. Turns are
 * re-sorted by `createdAt` defensively (callers are expected to pass
 * already-ordered rows, but this function stays pure and self-contained).
 * See the module docblock for the prompt-group segmentation this performs
 * to avoid duplicating user turns across a tool loop's continuation rows.
 */
export function reassembleEpisodeHistory(turns: ArchivedTurn[], options: ReassembleOptions = {}): ReassembleResult {
  const ordered = [...turns].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const { groups, warnings } = segmentPromptGroups(ordered);
  const result = reassembleGroups(groups, options);
  return { ...result, warnings };
}
