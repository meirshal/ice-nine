/**
 * Parsing helpers that turn the archive's verbatim envelopes into
 * renderable pieces for the AI Elements transcript view.
 *
 * `AgentTrace.outputMessages` is `[turn_end.message, ...toolResults]` —
 * one assistant AgentMessage envelope (text/thinking/toolCall content
 * parts, plus usage/model metadata) followed by the toolResult envelopes
 * for that LLM call. `inputMessages` is the LLM wire-format input; only
 * a trailing `role: 'user'` message is rendered as a user bubble (tool-
 * loop continuation rows end in toolResult echoes instead).
 */

interface ContentPartLike {
  type?: unknown;
  text?: unknown;
  thinking?: unknown;
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Joins `type: 'text'` parts of a content field (string or part array). */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c): c is ContentPartLike & { text: string } => isObject(c) && c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n');
}

export interface ParsedToolCall {
  id: string;
  name: string;
  args: unknown;
  result: { text: string; isError: boolean } | null;
}

export interface ParsedUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costTotalUSD?: number;
}

export interface ParsedTrace {
  /** Trailing user message of the input, if this row starts a user turn. */
  userText: string | null;
  assistantText: string;
  thinkingText: string;
  toolCalls: ParsedToolCall[];
  usage: ParsedUsage | null;
  stopReason: string | null;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function parseTrace(inputMessages: unknown, outputMessages: unknown): ParsedTrace {
  const input = Array.isArray(inputMessages) ? inputMessages : [];
  const output = Array.isArray(outputMessages) ? outputMessages : [];

  const last = input.at(-1);
  const userText = isObject(last) && last.role === 'user' ? contentText(last.content) || null : null;

  const assistant = output.find((m): m is Record<string, unknown> => isObject(m) && m.role === 'assistant');
  const results = output.filter(
    (m): m is Record<string, unknown> => isObject(m) && m.role === 'toolResult',
  );

  const parts = Array.isArray(assistant?.content) ? (assistant.content as ContentPartLike[]) : [];
  const assistantText = parts
    .filter((p) => isObject(p) && p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n');
  const thinkingText = parts
    .filter((p) => isObject(p) && p.type === 'thinking' && typeof p.thinking === 'string')
    .map((p) => p.thinking as string)
    .join('\n');

  const toolCalls: ParsedToolCall[] = parts
    .filter((p): p is ContentPartLike & { id: string; name: string } => isObject(p) && p.type === 'toolCall')
    .map((p) => {
      const match = results.find((r) => r.toolCallId === p.id);
      return {
        id: String(p.id),
        name: String(p.name ?? 'tool'),
        args: p.arguments ?? {},
        result: match
          ? { text: contentText(match.content), isError: match.isError === true }
          : null,
      };
    });

  let usage: ParsedUsage | null = null;
  if (isObject(assistant?.usage)) {
    const u = assistant.usage;
    const cost = isObject(u.cost) ? u.cost : {};
    usage = {
      inputTokens: num(u.input) + num(u.cacheRead) + num(u.cacheWrite),
      outputTokens: num(u.output),
      totalTokens: num(u.input) + num(u.cacheRead) + num(u.cacheWrite) + num(u.output),
      cacheReadTokens: num(u.cacheRead),
      cacheWriteTokens: num(u.cacheWrite),
      costTotalUSD: num(cost.total) || undefined,
    };
  }

  return {
    userText,
    assistantText,
    thinkingText,
    toolCalls,
    usage,
    stopReason: typeof assistant?.stopReason === 'string' ? assistant.stopReason : null,
  };
}

/** Pretty-printed JSON for CodeBlock rendering. */
export function toJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? 'null';
}
