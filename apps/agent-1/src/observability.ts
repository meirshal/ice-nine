/**
 * GenAI agent-graph spans for agent-1, sourced from Flue's `observe()`
 * live-activity hook (`@flue/runtime`).
 *
 * Flue emits a rich event union per turn / tool call / workflow run
 * (`FlueEvent`, see `node_modules/@flue/runtime/dist/types-CEfuEx4p.d.mts`).
 * We map a small, load-bearing subset — `turn`, `tool_call`, `agent_start` /
 * `agent_end` (paired into one `invoke_agent chat` span per agent run), and
 * `turn_request` (for content-capture correlation only) — onto OpenTelemetry
 * GenAI semantic-convention spans (`gen_ai.*` attributes) via
 * `@ice-nine/otel`'s `SpanData` model, and hand them to whichever sink is
 * active for the current context:
 *
 *   - HTTP path (an ALS `Invocation` is active, set up by the Hono
 *     middleware in `app.ts`): spans join the current trace and get
 *     buffered onto the invocation's `TelemetryBuffer`, flushed by the
 *     middleware at the end of the request.
 *   - WebSocket / Durable Object path (`Chat` DO handling hibernated
 *     WebSocket messages — no ALS invocation, since it's not routed through
 *     the Hono middleware): spans get a fresh root trace context and are
 *     sent immediately via a standalone `TelemetryBuffer`.
 *
 * `observe()`'s subscriber signature is
 * `(event: FlueEvent, ctx: FlueContext) => void | Promise<void>` — verified
 * against `@flue/runtime`'s shipped `.d.mts` (`FlueEventSubscriber` in
 * `index-CJV2M-Fk.d.mts`). `FlueContext.env` is a real, documented property
 * (platform env bindings), not a guess — see `types-CEfuEx4p.d.mts` line
 * ~470. Subscriber failures are logged and swallowed by Flue itself, but we
 * still wrap our own logic defensively — observability must never break the
 * agent.
 */
import { observe, type FlueEvent } from '@flue/runtime';
import {
  newSpanContext, resolveOtelConfig, TelemetryBuffer,
  getInvocation, type OtelEnv, type SpanData,
} from '@ice-nine/otel';
import agentVersions from './generated/agent-versions.json';

export interface GenAiMapperState {
  pendingInput: Map<string, string>;
  agentStart: Map<string, number>;
}
export function createGenAiMapperState(): GenAiMapperState {
  return { pendingInput: new Map(), agentStart: new Map() };
}

interface MapperOpts { captureContent: boolean }

// Per-agent content hash stamped at build time (`pnpm run stamp`, which
// invokes @ice-nine/feedback-runtime's bin/stamp-agent-versions.mjs).
// Falls back for agents added without re-stamping (should not happen — stamp
// runs in every dev/build/deploy).
export function promptVersion(agentName: string | undefined): string {
  return (agentVersions as Record<string, string>)[agentName ?? ''] ?? 'unversioned';
}

const MAX_PENDING_INPUT = 50;
const MAX_AGENT_START = 50;

/**
 * Pure mapper: turns a single Flue event into zero or more `SpanData`
 * records. No I/O, no clock dependency beyond `Date.now()` — safe to
 * unit-test directly (see `tests/genai-mapper.test.ts`).
 */
export function genAiSpansFromEvent(
  event: FlueEvent & { instanceId?: string },
  state: GenAiMapperState,
  opts: MapperOpts
): SpanData[] {
  const now = Date.now();
  const conversation: Record<string, string> = event.instanceId
    ? { 'gen_ai.conversation.id': event.instanceId }
    : {};

  if (event.type === 'agent_start') {
    if (event.instanceId) {
      if (state.agentStart.size >= MAX_AGENT_START) {
        const oldestKey = state.agentStart.keys().next().value;
        if (oldestKey !== undefined) state.agentStart.delete(oldestKey);
      }
      state.agentStart.set(event.instanceId, now);
    }
    return [];
  }

  if (event.type === 'agent_end') {
    if (!event.instanceId) return [];
    const startTimeMs = state.agentStart.get(event.instanceId) ?? now;
    state.agentStart.delete(event.instanceId);
    return [{
      name: 'invoke_agent chat',
      kind: 'INTERNAL',
      context: newSpanContext(true),
      startTimeMs,
      endTimeMs: now,
      status: 'OK',
      attributes: {
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.agent.name': 'chat',
        'ice_nine.prompt_version': promptVersion('chat'),
        ...conversation,
      },
    }];
  }

  if (event.type === 'turn_request') {
    if (opts.captureContent) {
      if (state.pendingInput.size >= MAX_PENDING_INPUT) {
        const oldestKey = state.pendingInput.keys().next().value;
        if (oldestKey !== undefined) state.pendingInput.delete(oldestKey);
      }
      state.pendingInput.set(event.turnId, JSON.stringify(event.input.messages));
    }
    return [];
  }

  if (event.type === 'tool_call') {
    return [{
      name: `execute_tool ${event.toolName}`,
      kind: 'INTERNAL',
      context: newSpanContext(true),
      startTimeMs: now - event.durationMs,
      endTimeMs: now,
      status: event.isError ? 'ERROR' : 'OK',
      attributes: {
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': event.toolName,
        'gen_ai.tool.call.id': event.toolCallId,
        'ice_nine.prompt_version': promptVersion('chat'),
        ...conversation,
      },
    }];
  }

  if (event.type === 'turn') {
    const model = event.model ?? 'unknown';
    const input = state.pendingInput.get(event.turnId);
    state.pendingInput.delete(event.turnId);
    const agentName = event.purpose === 'agent' ? 'chat' : undefined;
    const attributes: SpanData['attributes'] = {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': event.provider ?? 'anthropic',
      'gen_ai.request.model': model,
      'gen_ai.response.finish_reasons': event.stopReason ?? '',
      'flue.turn.purpose': event.purpose,
      'flue.turn_id': event.turnId,
      'ice_nine.prompt_version': promptVersion(agentName),
      ...conversation,
    };
    if (agentName) attributes['gen_ai.agent.name'] = agentName;
    if (event.usage) {
      attributes['gen_ai.usage.input_tokens'] = event.usage.input;
      attributes['gen_ai.usage.output_tokens'] = event.usage.output;
      attributes['gen_ai.usage.cache_read_tokens'] = event.usage.cacheRead;
      attributes['gen_ai.usage.cache_write_tokens'] = event.usage.cacheWrite;
      attributes['gen_ai.usage.cost_total'] = event.usage.cost.total;
    }
    if (opts.captureContent && input) attributes['gen_ai.input.messages'] = input;
    if (opts.captureContent && event.output) {
      attributes['gen_ai.output.messages'] = JSON.stringify([event.output]);
    }
    return [{
      name: `chat ${model}`,
      kind: 'CLIENT',
      context: newSpanContext(true),
      startTimeMs: now - event.durationMs,
      endTimeMs: now,
      status: event.isError ? 'ERROR' : 'OK',
      attributes,
    }];
  }

  return [];
}

const mapperState = createGenAiMapperState();

/**
 * Registers the live `genAiSpansFromEvent` subscriber with Flue's global
 * `observe()` hook. Call once at Worker module scope (see `src/app.ts`).
 */
export function registerGenAiObserver(): void {
  observe((event, ctx) => {
    // Fire-and-forget: `observe()` observes rejections but does not await
    // the subscriber, so returning the promise is enough to get errors
    // logged without blocking event emission.
    return handleEvent(event, ctx).catch(() => {
      // observability must never break the agent
    });
  });
}

async function handleEvent(
  event: FlueEvent,
  ctx: { env: OtelEnv }
): Promise<void> {
  const env = ctx.env;
  if (!env) return;
  const config = resolveOtelConfig({
    ...env,
    OTEL_SERVICE_NAME: env.OTEL_SERVICE_NAME ?? 'agent-1',
  });
  if (!config.enabled) return;

  const spans = genAiSpansFromEvent(event as FlueEvent & { instanceId?: string }, mapperState, {
    captureContent: config.captureGenAiContent,
  });
  if (!spans.length) return;

  const inv = getInvocation();
  if (inv) {
    // HTTP path: join the active trace — re-parent onto the current span.
    for (const s of spans) {
      const parent = inv.currentSpan?.toData().context;
      if (parent) {
        s.context = { ...s.context, traceId: parent.traceId };
        s.parentSpanId = parent.spanId;
      }
      inv.buffer.addSpan(s);
    }
    return;
  }

  // DO/WebSocket path: no ALS invocation — standalone immediate send. The
  // subscriber's returned promise is observed (not awaited) by Flue, so we
  // must fully await the flush ourselves before this async function settles.
  const buffer = new TelemetryBuffer(config);
  for (const s of spans) buffer.addSpan(s);
  await buffer.flush();
}
