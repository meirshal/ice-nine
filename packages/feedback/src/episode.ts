/**
 * Episode schema — the unit of agentic replay. A "chat" episode
 * freezes conversation history up to (not including) the trigger user
 * message; a "workflow" episode freezes a workflow's trigger payload. Both
 * carry an (optional-in-practice) `workspaceSeed` snapshot of the workspace
 * state the episode started from.
 *
 * Structural types only — this package must not depend on @flue/runtime.
 * `AgentMessage` here is a local structural mirror of pi-ai's `Message`
 * union (the archive stores these envelopes verbatim) — just enough shape
 * for reassembly/stripping/pruning logic to touch. Provider-internal fields
 * (usage, responseId, cost, ...) are NOT deep-validated by the Zod schemas
 * below (`passthrough()`); messages are opaque envelopes as far as this
 * package's validation is concerned.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Structural message types
// ---------------------------------------------------------------------------

export interface TextContent {
  type: 'text';
  text: string;
  textSignature?: string;
}
export interface ThinkingContent {
  type: 'thinking';
  thinking: string;
  thinkingSignature?: string;
  redacted?: boolean;
}
export interface ImageContent {
  type: 'image';
  data: string;
  mimeType: string;
}
export interface ToolCallContent {
  type: 'toolCall';
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  thoughtSignature?: string;
}

export type AssistantContent = TextContent | ThinkingContent | ToolCallContent;
export type UserContent = TextContent | ImageContent;
export type ToolResultContent = TextContent | ImageContent;

export interface UserMessage {
  role: 'user';
  content: string | UserContent[];
  timestamp?: number;
}
export interface AssistantMessage {
  role: 'assistant';
  content: AssistantContent[];
  api?: string;
  provider?: string;
  model?: string;
  responseModel?: string;
  responseId?: string;
  usage?: unknown;
  stopReason?: string;
  errorMessage?: string;
  timestamp?: number;
}
export interface ToolResultMessage {
  role: 'toolResult';
  toolCallId: string;
  toolName: string;
  content: ToolResultContent[];
  details?: unknown;
  isError?: boolean;
  timestamp?: number;
}

/** The archive's envelope-fidelity capture — pi-ai's `Message` union, mirrored. */
export type AgentMessage = UserMessage | AssistantMessage | ToolResultMessage;

/** LLM wire-format message (what actually went to the provider). Opaque —
 * only `role` and, for user messages, `content` are relied on structurally. */
export interface LlmMessage {
  role: string;
  content?: unknown;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Workspace seed
// ---------------------------------------------------------------------------

/** Per-file cap: files larger than this are dropped from the seed. */
export const FILE_CAP_BYTES = 65536;
/** Whole-episode cap across all seeded files combined. */
export const EPISODE_CAP_BYTES = 524288;

export type WorkspaceSeedFile = { text: string } | { base64: string };

export interface WorkspaceSeed {
  files: Record<string, WorkspaceSeedFile>;
  /** True when one or more files were dropped/omitted to respect the caps. */
  truncated?: boolean;
  totalBytes: number;
}

// ---------------------------------------------------------------------------
// Episode input — discriminated union
// ---------------------------------------------------------------------------

export interface ChatEpisodeInput {
  kind: 'chat';
  v: 2;
  /** Frozen context BEFORE the trigger message — envelope-fidelity messages
   * copied verbatim from the archive (reassembled + thinking-stripped at
   * freeze time; see `reassembleEpisodeHistory`). */
  history: AgentMessage[];
  /** The user message that starts the live replay. */
  trigger: { text: string };
  /** Recorded model, for fidelity. */
  model: string;
  workspaceSeed: WorkspaceSeed;
}

export interface WorkflowEpisodeInput {
  kind: 'workflow';
  v: 2;
  /** e.g. 'periodic-summary' */
  workflow: string;
  /** Frozen trigger body, e.g. { trigger: 'cron', payload: {} } */
  payload: unknown;
  model?: string;
  workspaceSeed: WorkspaceSeed;
}

export type EpisodeInput = ChatEpisodeInput | WorkflowEpisodeInput;

// ---------------------------------------------------------------------------
// Zod validation
// ---------------------------------------------------------------------------

/** Opaque envelope — only `role` is asserted; every other field passes through
 * unvalidated (provider internals are not this package's concern). */
const agentMessageSchema = z.object({ role: z.string() }).passthrough();

const workspaceSeedFileSchema = z
  .object({ text: z.string().optional(), base64: z.string().optional() })
  .refine((f) => typeof f.text === 'string' || typeof f.base64 === 'string', {
    message: 'workspace seed file needs text or base64',
  });

const workspaceSeedSchema = z.object({
  files: z.record(z.string(), workspaceSeedFileSchema),
  truncated: z.boolean().optional(),
  totalBytes: z.number(),
});

const chatEpisodeSchema = z.object({
  kind: z.literal('chat'),
  v: z.literal(2),
  history: z.array(agentMessageSchema),
  trigger: z.object({ text: z.string() }),
  model: z.string(),
  workspaceSeed: workspaceSeedSchema,
});

const workflowEpisodeSchema = z.object({
  kind: z.literal('workflow'),
  v: z.literal(2),
  workflow: z.string(),
  payload: z.unknown(),
  model: z.string().optional(),
  workspaceSeed: workspaceSeedSchema,
});

export const episodeInputSchema = z.discriminatedUnion('kind', [chatEpisodeSchema, workflowEpisodeSchema]);

// ---------------------------------------------------------------------------
// v1 -> v2 lift
// ---------------------------------------------------------------------------

/** v1 turn-shape: `{ systemInstructions, inputMessages, model }`, no `kind`. */
const v1ChatInputSchema = z.object({
  systemInstructions: z.unknown().optional(),
  inputMessages: z.array(z.unknown()),
  model: z.string(),
});

function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === 'object' && 'type' in part && (part as { type?: unknown }).type === 'text' &&
        typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : '',
      )
      .filter((t) => t.length > 0)
      .join('\n');
  }
  return '';
}

const EMPTY_WORKSPACE_SEED: WorkspaceSeed = { files: {}, totalBytes: 0 };

/**
 * Validates + normalizes an arbitrary `DatasetItem.input` value into a v2
 * `EpisodeInput`. v2 inputs pass through validated as-is. v1 turn-shapes
 * (no `kind` discriminant) are lifted per the design: the trigger is the LAST
 * `role: 'user'` message (not necessarily the literal last message — throws
 * a clear error if no user-role message is present), `history` becomes
 * every input message before it, `trigger.text` is extracted from that
 * message's content, and `workspaceSeed` is empty (v1 never captured one).
 * Lifted `history` is wire-shape (`LlmMessage[]`, not envelope-fidelity
 * `AgentMessage[]`) — downstream (feedback-runtime) detects this
 * structurally when building the preloaded session, per the plan's note
 * that this is the one case where the preload adapter still upgrades
 * messages.
 */
export function normalizeEpisodeInput(input: unknown): EpisodeInput {
  const v2 = episodeInputSchema.safeParse(input);
  if (v2.success) {
    return v2.data as EpisodeInput;
  }

  const hasKind = typeof input === 'object' && input !== null && 'kind' in input;
  if (!hasKind) {
    const v1 = v1ChatInputSchema.safeParse(input);
    if (v1.success) {
      const { inputMessages, model } = v1.data;
      let lastUserIdx = -1;
      for (let i = inputMessages.length - 1; i >= 0; i--) {
        const candidate = inputMessages[i] as { role?: unknown } | undefined;
        if (candidate && candidate.role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      if (lastUserIdx === -1) {
        throw new Error(
          'normalizeEpisodeInput: v1 turn-shape has no role:"user" message to use as the trigger',
        );
      }
      // Drop any message whose role isn't one of the three the preloaded
      // session store / replay harness actually understand — e.g. a stray
      // `role: 'system'` entry captured in v1's flat `inputMessages` would
      // otherwise be lifted straight into `history` and confuse replay.
      const HISTORY_ROLES = new Set(['user', 'assistant', 'toolResult']);
      const history = inputMessages
        .slice(0, lastUserIdx)
        .filter((m) => {
          const role = (m as { role?: unknown } | undefined)?.role;
          return typeof role === 'string' && HISTORY_ROLES.has(role);
        }) as unknown as AgentMessage[];
      const last = inputMessages[lastUserIdx];
      const trigger = { text: extractText((last as { content?: unknown } | undefined)?.content) };
      return {
        kind: 'chat',
        v: 2,
        history,
        trigger,
        model,
        workspaceSeed: EMPTY_WORKSPACE_SEED,
      };
    }
  }

  throw new Error(
    `normalizeEpisodeInput: unrecognized EpisodeInput shape: ${JSON.stringify(input).slice(0, 200)}`,
  );
}
