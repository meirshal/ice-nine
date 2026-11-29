/**
 * Replay core — graduates the original replay spike
 * (`git show 81479fc:apps/agent-1/src/workflows/replay-spike.ts`, verified
 * live on the PR preview) into
 * the shared runtime package.
 *
 * `reassembleEpisodeHistory` (prompt-group segmentation, thinking-strip,
 * dangling-toolCall pruning) already lives in the PURE `@ice-nine/feedback`
 * package (`packages/feedback/src/reassemble.ts`) — this module imports it
 * rather than reimplementing it. What's here is the Flue-specific half: an
 * `AgentMessage[]` -> `SessionData` v4 entry chain, an in-memory
 * `SessionStore` that preloads that chain, a structural wrapper around
 * `CreatedAgent.initialize()` that overrides `sandbox`/`persist`/`tools`
 *, and `prepareChatReplay`, which turns a frozen `ChatEpisodeInput`
 * (v2, or a lifted v1 item) into the store + trigger text + model a caller
 * needs to run `session.prompt()`.
 */
import type { CreatedAgent, SessionData, SessionStore } from '@flue/runtime';
import type { AgentMessage, ChatEpisodeInput, LlmMessage } from '@ice-nine/feedback';

// ---------------------------------------------------------------------------
// buildSessionData — AgentMessage[] -> SessionData v4 entry chain
// ---------------------------------------------------------------------------

/**
 * Pure: `AgentMessage[]` -> `SessionData` v4 (deterministic entry ids
 * `e1..eN`, `parentId` chain, `leafId` = last entry, or `null` if empty).
 * Graduated from the T0 spike's `buildSessionData` (which used
 * `crypto.randomUUID()` ids) — deterministic ids make replay reproducible
 * and are trivial to assert on in tests.
 */
export function buildSessionData(messages: AgentMessage[]): SessionData {
  const now = new Date().toISOString();
  let parentId: string | null = null;
  const entries = messages.map((message, idx) => {
    const id = `e${idx + 1}`;
    const entry = {
      type: 'message' as const,
      id,
      parentId,
      timestamp: now,
      message,
    };
    parentId = id;
    return entry;
  });
  const last = entries[entries.length - 1];
  return {
    version: 4,
    entries,
    leafId: last ? last.id : null,
    metadata: {},
    createdAt: now,
    updatedAt: now,
  } as unknown as SessionData;
}

// ---------------------------------------------------------------------------
// createPreloadedStore — in-memory SessionStore seeded with a fixed SessionData
// ---------------------------------------------------------------------------

/**
 * In-memory `SessionStore` seeded with a fixed `SessionData`.
 *
 * - `load(id)` returns the last `save(id, …)` for that id when present,
 *   otherwise a clone of the seed. Cloning on every load prevents a caller
 *   mutating the loaded copy from corrupting the seed / saved entry.
 * - Why save must feed load: if Flue reloads session state mid multi-turn
 *   tool loop (or after a future SDK change), always-seed would drop tool
 *   results written by prior turns. `usageFromSavedStore` still reads the
 *   `saved` Map for cost accounting.
 * - Key note: unknown keys still get the seed (single harness per item).
 * - `delete(id)` clears that Map entry so the next load falls back to seed.
 */
export function createPreloadedStore(seed: SessionData): SessionStore & { saved: Map<string, SessionData> } {
  const saved = new Map<string, SessionData>();
  return {
    saved,
    async load(id) {
      const current = saved.get(id);
      return structuredClone(current ?? seed);
    },
    async save(id, data) {
      saved.set(id, data);
    },
    async delete(id) {
      saved.delete(id);
    },
  };
}

// ---------------------------------------------------------------------------
// wrapAgentForReplay — structural CreatedAgent.initialize() wrapper 
// ---------------------------------------------------------------------------

export interface ReplayAgentOverrides {
  sandbox?: NonNullable<Awaited<ReturnType<CreatedAgent['initialize']>>>['sandbox'];
  persist?: NonNullable<Awaited<ReturnType<CreatedAgent['initialize']>>>['persist'];
  tools?: NonNullable<Awaited<ReturnType<CreatedAgent['initialize']>>>['tools'];
}

/**
 * Wraps a `CreatedAgent` (structurally `{ __flueCreatedAgent: true,
 * initialize(ctx) => AgentRuntimeConfig }`) so the config it
 * returns has `sandbox`/`persist`/`tools` overridden for replay — a fresh
 * namespaced+seeded workspace, a preloaded (chat) or empty (workflow)
 * `SessionStore`, and (optionally) a tool-palette override. Every other
 * field the app's real agent factory returns (model, instructions, skills,
 * thinkingLevel, compaction, ...) passes through untouched — replay must run
 * the SAME prompt/tool wiring production uses, per the design ("re-implementing
 * the loop is rejected: it would drift from production immediately").
 */
export function wrapAgentForReplay<TPayload = unknown, TEnv = unknown>(
  agent: CreatedAgent<TPayload, TEnv>,
  overrides: ReplayAgentOverrides,
): CreatedAgent<TPayload, TEnv> {
  return {
    __flueCreatedAgent: true,
    async initialize(context) {
      const config = await agent.initialize(context);
      return {
        ...config,
        ...(overrides.sandbox !== undefined ? { sandbox: overrides.sandbox } : {}),
        ...(overrides.persist !== undefined ? { persist: overrides.persist } : {}),
        ...(overrides.tools !== undefined ? { tools: overrides.tools } : {}),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// prepareChatReplay — episode -> { store, triggerText, model }
// ---------------------------------------------------------------------------

export interface PreparedChatReplay {
  store: SessionStore & { saved: Map<string, SessionData> };
  triggerText: string;
  model: string;
  /** Number of preloaded (seed) entries — `usageFromSavedStore` skips these
   * so historical assistant envelopes' usage isn't double-counted as replay
   * spend. */
  preloadedCount: number;
}

// ---------------------------------------------------------------------------
// usageFromSavedStore — aggregate REAL replay spend from persisted entries
// ---------------------------------------------------------------------------

export interface AggregatedUsage {
  tokensIn: number;
  tokensOut: number;
  /** tokensIn + tokensOut. */
  total: number;
  /** Number of assistant envelopes (LLM calls) counted. 0 means the store
   * never saw a save (e.g. a stubbed harness in tests) — callers should fall
   * back to reply-level usage. */
  calls: number;
}

/**
 * Sums usage across EVERY LLM call of a replayed episode, from the session
 * entries Flue persisted into the replay store — not just the final
 * `PromptResponse` (live-caught: a tool-loop episode makes N calls; final-
 * reply usage under-counted both the token budget and the cost dial by the
 * first N-1 calls; the workflow path had no usage at all). Counts assistant
 * envelopes beyond `preloadedCount` in each saved session, summing
 * `input + cacheRead + cacheWrite` as tokensIn (total prompt-side tokens —
 * cache reads/writes are real, if discounted, spend) and `output` as
 * tokensOut. Multiple saves per session overwrite in the Map, so only each
 * session's final state is counted; multiple sessions (a workflow calling
 * `ctx.init` more than once shares one store) are all summed.
 */
export function usageFromSavedStore(
  store: { saved: Map<string, SessionData> },
  preloadedCount: number,
): AggregatedUsage {
  let tokensIn = 0;
  let tokensOut = 0;
  let calls = 0;
  for (const data of store.saved.values()) {
    const entries = (data as unknown as { entries?: unknown[] }).entries ?? [];
    for (const entry of entries.slice(preloadedCount)) {
      const message = (entry as { message?: { role?: unknown; usage?: unknown } }).message;
      if (!message || message.role !== 'assistant') continue;
      const usage = message.usage as
        | { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
        | undefined;
      if (!usage) continue;
      calls++;
      tokensIn += (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
      tokensOut += usage.output ?? 0;
    }
  }
  return { tokensIn, tokensOut, total: tokensIn + tokensOut, calls };
}

const DEFAULT_REPLAY_MODEL = 'anthropic/claude-sonnet-4-5';

/** Structural check: v2 `ChatEpisodeInput.history` holds envelope-fidelity
 * `AgentMessage`s (`role: 'user' | 'assistant' | 'toolResult'`); a lifted v1
 * item's `history` is wire-shape `LlmMessage[]` (`normalizeEpisodeInput` in
 * `@ice-nine/feedback`) which may carry roles like `'system'`
 * or provider-specific shapes and never has `toolResult`-role entries with
 * `toolCallId`. The one reliable structural signal: an `AgentMessage` never
 * has `role: 'system'` (pi-ai's envelope union is user/assistant/toolResult
 * only), and an `AgentMessage` assistant entry uses `content: AssistantContent[]`
 * (array), while wire messages commonly use a bare string or a differently
 * shaped array. We use a narrower, positive signal instead: presence of a
 * `toolResult`-role message (only `AgentMessage` has that role) OR every
 * message already carrying assistant envelope fields (`api`/`provider`).
 * Absent those signals we conservatively treat history as wire-shape needing
 * upgrade IF the episode has no `api`-tagged assistant message at all — see
 * `looksLikeEnvelopeHistory`.
 */
function looksLikeEnvelopeHistory(history: AgentMessage[] | LlmMessage[]): boolean {
  return history.some((m) => {
    const role = (m as { role?: unknown }).role;
    if (role === 'toolResult') return true;
    if (role === 'assistant') {
      const api = (m as { api?: unknown }).api;
      return typeof api === 'string';
    }
    return false;
  });
}

/**
 * Upgrades a lifted-v1 wire-shape assistant message to a minimal
 * `AgentMessage` envelope by filling the fields Flue's `SessionData` type
 * requires but v1's wire capture never had: `api: 'anthropic-messages'`, `provider: 'anthropic'`,
 * `model: episode.model`. `content` is normalized to an array of `text`
 * content items (v1 wire messages carry either a string or an array of
 * `{ type: 'text', text }`-shaped parts).
 */
function upgradeWireMessage(message: LlmMessage, model: string): AgentMessage {
  const role = message.role;
  if (role === 'assistant') {
    const content = normalizeAssistantContent(message.content);
    return {
      role: 'assistant',
      content,
      api: 'anthropic-messages',
      provider: 'anthropic',
      model,
    };
  }
  if (role === 'user') {
    const content = typeof message.content === 'string' || Array.isArray(message.content)
      ? (message.content as string | AgentMessage[])
      : '';
    return { role: 'user', content: content as never };
  }
  // toolResult or anything else structurally unexpected: pass through as-is
  // (opaque envelope, per @ice-nine/feedback's `agentMessageSchema`
  // `.passthrough()` policy) — this is a defensive fallback, not the
  // expected v1 shape.
  return message as unknown as AgentMessage;
}

function normalizeAssistantContent(content: unknown): Array<{ type: 'text'; text: string }> {
  if (typeof content === 'string') {
    return [{ type: 'text', text: content }];
  }
  if (Array.isArray(content)) {
    return content
      .filter((c): c is { type: string; text?: string } => !!c && typeof c === 'object')
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => ({ type: 'text' as const, text: c.text as string }));
  }
  return [];
}

/**
 * Builds what `wrapAgentForReplay` + `session.prompt()` need to run a chat
 * episode: a preloaded `SessionStore` (from `history`) and the trigger text
 * to prompt with. Handles BOTH message shapes an episode's `history` may
 * carry: v2 episodes' `history` is already envelope-fidelity
 * `AgentMessage[]` (used directly); a lifted v1 item's `history` is
 * wire-shape `LlmMessage[]` and gets the minimal per-message upgrade
 * described above. Mixed/ambiguous input is treated conservatively — if
 * ANY message already looks like an `AgentMessage` envelope, the whole
 * history is assumed to be v2 shape and passed through unchanged (v2 never
 * partially upgrades).
 */
export function prepareChatReplay(episode: ChatEpisodeInput): PreparedChatReplay {
  const isEnvelopeShape = looksLikeEnvelopeHistory(episode.history);
  const messages: AgentMessage[] = isEnvelopeShape
    ? episode.history
    : (episode.history as unknown as LlmMessage[]).map((m) => upgradeWireMessage(m, episode.model));

  const seed = buildSessionData(messages);
  const store = createPreloadedStore(seed);

  return {
    store,
    triggerText: episode.trigger.text,
    model: episode.model || DEFAULT_REPLAY_MODEL,
    preloadedCount: messages.length,
  };
}
