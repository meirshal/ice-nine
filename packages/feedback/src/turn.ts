/**
 * Turn payload assembly — pairs Flue `turn_request` + `turn_end` events into
 * the archive row shape. Content follows the OTel GenAI message conventions
 * (the same shapes @ice-nine/otel emits as span events when content capture
 * is on): input messages, output messages, system instructions.
 *
 * Structural types only: this package must not depend on @flue/runtime.
 */
export interface TurnRequestLike {
  type: 'turn_request';
  turnId: string;
  model: string;
  input: { systemPrompt?: string; messages: unknown[]; tools?: unknown[] };
}

export interface TurnEndLike {
  type: 'turn_end';
  turnId: string;
  message: unknown;
  toolResults: unknown[];
}

export interface TurnPayload {
  systemInstructions: string | null;
  inputMessages: unknown[];
  outputMessages: unknown[];
  model: string;
  tokensIn?: number;
  tokensOut?: number;
}

/**
 * Pull tokens from a Flue/provider assistant envelope's `usage` block
 * (same shape the GenAI spans and `usageFromSavedStore` already use).
 * Returns empty when usage is absent so callers can leave DB columns null.
 */
export function usageFromEnvelope(message: unknown): { tokensIn?: number; tokensOut?: number } {
  if (!message || typeof message !== 'object') return {};
  const usage = (message as { usage?: Record<string, unknown> }).usage;
  if (!usage || typeof usage !== 'object') return {};
  const hasAny =
    usage.input !== undefined ||
    usage.output !== undefined ||
    usage.cacheRead !== undefined ||
    usage.cacheWrite !== undefined;
  if (!hasAny) return {};
  const input = typeof usage.input === 'number' ? usage.input : 0;
  const cacheRead = typeof usage.cacheRead === 'number' ? usage.cacheRead : 0;
  const cacheWrite = typeof usage.cacheWrite === 'number' ? usage.cacheWrite : 0;
  const output = typeof usage.output === 'number' ? usage.output : 0;
  return {
    tokensIn: input + cacheRead + cacheWrite,
    tokensOut: output,
  };
}

export function pairTurnEvents(req: TurnRequestLike, end: TurnEndLike): TurnPayload {
  if (req.turnId !== end.turnId) {
    throw new Error(`turnId mismatch: ${req.turnId} != ${end.turnId}`);
  }
  const usage = usageFromEnvelope(end.message);
  return {
    systemInstructions: req.input.systemPrompt ?? null,
    inputMessages: req.input.messages,
    outputMessages: [end.message, ...end.toolResults],
    model: req.model,
    ...usage,
  };
}
