#!/usr/bin/env tsx
/**
 * Agent CLI — a terminal REPL that connects to `apps/agent-1` over WebSocket.
 *
 * Speaks the same protocol as `useAgentChat` / `useAgent` from
 * `@cloudflare/ai-chat/react`:
 *
 *   - Connects to `${APP_URL}/agent/agents/agent-one/{conversationId}`
 *     (the gateway forwards `/agent/*` to the agent-1 Worker; the Worker's
 *     `routeAgentRequest` then resolves `/agents/agent-one/<id>` to the
 *     `AgentOne` Durable Object).
 *   - Sends user turns as `cf_agent_use_chat_request` frames whose
 *     `init.body` is a JSON-encoded `{ messages: UIMessage[] }` payload.
 *   - Receives `cf_agent_use_chat_response` frames whose `body` field is
 *     a JSON-encoded AI SDK v5 UI-message-stream event (text-delta,
 *     tool-input-available, tool-output-available, finish, etc.).
 *   - Receives `cf_agent_chat_messages` for full-history replays on
 *     connect/reconnect.
 *
 * Reference: see `node_modules/@cloudflare/ai-chat/dist/types.d.ts` for the
 * full enum of frame types (`MessageType`) and their payload shapes.
 *
 * Usage:
 *   pnpm agent [conversationId]
 *
 * Environment:
 *   APP_URL              Base URL of the front door (web-app-1) (default: http://localhost:3001)
 *   CF_ACCESS_JWT        Cf-Access-Jwt-Assertion value (local dev: empty is OK; prod: required)
 *   CONVERSATION_ID      Defaults to "cli-<timestamp>"
 *
 * Examples:
 *   APP_URL=http://localhost:3001 pnpm agent
 *   APP_URL=https://agent.example.com CF_ACCESS_JWT=eyJ... pnpm agent my-thread
 */
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, stderr, env, argv, exit } from 'node:process';
import { homedir } from 'node:os';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const CONFIG_FILE = join(homedir(), '.ice-nine', 'agent-cli.json');

interface CliConfig {
  appUrl?: string;
  cfAccessJwt?: string;
  conversationId?: string;
}

function loadConfig(): CliConfig {
  if (!existsSync(CONFIG_FILE)) return {};
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

function showHelp(): void {
  stderr.write(`Agent CLI — WebSocket REPL for apps/agent-1

Usage:
  pnpm agent [conversationId]
  pnpm agent --help

Environment:
  APP_URL          Front-door base URL (default: http://localhost:3001)
  CF_ACCESS_JWT    Cf-Access-Jwt-Assertion header value (required in prod)
  CONVERSATION_ID  Override the conversation id (default: cli-<timestamp>)

Config file: ${CONFIG_FILE}
  { "appUrl": "...", "cfAccessJwt": "...", "conversationId": "..." }

REPL commands:
  .help          Show this help
  .exit / .quit  Disconnect and exit
  .reset         Clear the conversation history on the server
`);
}

// Handle --help / -h before opening a WebSocket so `pnpm agent --help` works
// even when there is no Worker running.
if (argv.includes('--help') || argv.includes('-h')) {
  showHelp();
  exit(0);
}

const cfg = loadConfig();
const APP_URL = env.APP_URL ?? cfg.appUrl ?? 'http://localhost:3001';
const JWT = env.CF_ACCESS_JWT ?? cfg.cfAccessJwt ?? '';
const conversationId =
  argv[2] ?? env.CONVERSATION_ID ?? cfg.conversationId ?? `cli-${Date.now()}`;

const wsUrl = `${APP_URL.replace(/^http/, 'ws')}/agent/agents/agent-one/${encodeURIComponent(
  conversationId,
)}`;

stderr.write(`Connecting to ${wsUrl}\n`);
stderr.write(`Conversation: ${conversationId}\n`);
stderr.write(
  `Type .exit to quit, .reset to clear conversation, .help for commands.\n\n`,
);

// Built-in WebSocket is available in Node 22+. We pass the CF Access header
// via the second-argument options object (a non-standard Node extension —
// browsers don't support per-WS headers, but Node and undici do).
const wsOptions = JWT
  ? ({ headers: { 'Cf-Access-Jwt-Assertion': JWT } } as unknown as undefined)
  : undefined;
const ws = new WebSocket(wsUrl, wsOptions);

let assistantStreaming = false;
const pendingToolCalls = new Map<string, { name: string }>();

ws.addEventListener('open', () => {
  stderr.write('Connected.\n\n');
  void startRepl();
});

ws.addEventListener('error', (e: Event) => {
  const message =
    typeof (e as Event & { message?: string }).message === 'string'
      ? (e as Event & { message?: string }).message
      : String(e);
  stderr.write(`WebSocket error: ${message}\n`);
  exit(1);
});

ws.addEventListener('close', (e: CloseEvent) => {
  stderr.write(`\nDisconnected (${e.code}${e.reason ? `: ${e.reason}` : ''})\n`);
  exit(0);
});

ws.addEventListener('message', (e: MessageEvent) => {
  let msg: unknown;
  try {
    msg = JSON.parse(typeof e.data === 'string' ? e.data : String(e.data));
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object' || !('type' in msg)) return;

  const frame = msg as { type: string; [k: string]: unknown };
  switch (frame.type) {
    case 'cf_agent_use_chat_response': {
      // `body` is a JSON-encoded AI SDK v5 UI-message-stream event.
      // `done: true` with empty body signals turn completion.
      if (frame.done === true) {
        if (assistantStreaming) {
          stdout.write('\n\n');
          assistantStreaming = false;
        }
        return;
      }
      if (frame.error === true) {
        stderr.write(`\n[error: ${String(frame.body)}]\n`);
        return;
      }
      handleStreamEvent(typeof frame.body === 'string' ? frame.body : '');
      break;
    }
    case 'cf_agent_chat_messages':
      // Full history replay — happens on connect and after `saveMessages`.
      // We don't print history; the REPL only renders new turns.
      break;
    case 'cf_agent_chat_clear':
      stderr.write('[server cleared messages]\n');
      break;
    case 'cf_agent_message_updated':
      // Tool result was applied to an existing message — ignore for REPL display.
      break;
    case 'cf_agent_stream_resuming':
    case 'cf_agent_stream_resume_none':
      // We don't currently attempt mid-stream resumption from the CLI.
      break;
    default:
      stderr.write(`[unknown frame: ${frame.type}]\n`);
  }
});

/**
 * Decode a single AI SDK v5 UI-message-stream event (already JSON-stringified
 * by the server). Reference shapes — see the `streamText` / `toUIMessageStream`
 * docs in `ai@4` and the chunk dispatcher in
 * `@cloudflare/ai-chat/dist/index.js` (`_streamSSEReply`).
 */
function handleStreamEvent(bodyJson: string): void {
  if (!bodyJson) return;
  let event: { type?: string; [k: string]: unknown };
  try {
    event = JSON.parse(bodyJson);
  } catch {
    return;
  }
  switch (event.type) {
    case 'start':
    case 'start-step':
    case 'finish-step':
    case 'message-metadata':
      // Boundary markers — nothing to print.
      break;
    case 'text-start':
      if (!assistantStreaming) {
        stdout.write('agent> ');
        assistantStreaming = true;
      }
      break;
    case 'text-delta': {
      if (!assistantStreaming) {
        stdout.write('agent> ');
        assistantStreaming = true;
      }
      const delta = typeof event.delta === 'string' ? event.delta : '';
      stdout.write(delta);
      break;
    }
    case 'text-end':
      // Wait for `done: true` to emit the trailing newline.
      break;
    case 'reasoning-start':
      stderr.write('\n[reasoning…]\n');
      break;
    case 'reasoning-delta':
      // Reasoning deltas are noisy — skip for default REPL view.
      break;
    case 'reasoning-end':
      break;
    case 'tool-input-start': {
      const id =
        typeof event.toolCallId === 'string' ? event.toolCallId : 'unknown';
      const name =
        typeof event.toolName === 'string' ? event.toolName : 'unknown';
      pendingToolCalls.set(id, { name });
      stderr.write(`\n[tool: ${name}]\n`);
      break;
    }
    case 'tool-input-delta':
      // Streaming input args — suppress.
      break;
    case 'tool-input-available': {
      const id =
        typeof event.toolCallId === 'string' ? event.toolCallId : 'unknown';
      const name =
        typeof event.toolName === 'string' ? event.toolName : 'unknown';
      if (!pendingToolCalls.has(id)) {
        pendingToolCalls.set(id, { name });
        stderr.write(`\n[tool: ${name}]\n`);
      }
      break;
    }
    case 'tool-output-available': {
      const id =
        typeof event.toolCallId === 'string' ? event.toolCallId : 'unknown';
      const t = pendingToolCalls.get(id);
      stderr.write(`[result: ${t?.name ?? '?'}]\n`);
      pendingToolCalls.delete(id);
      break;
    }
    case 'tool-output-error': {
      const id =
        typeof event.toolCallId === 'string' ? event.toolCallId : 'unknown';
      const t = pendingToolCalls.get(id);
      const text =
        typeof event.errorText === 'string' ? event.errorText : 'error';
      stderr.write(`[tool error: ${t?.name ?? '?'} — ${text}]\n`);
      pendingToolCalls.delete(id);
      break;
    }
    case 'tool-approval-request':
      stderr.write('\n[tool approval requested — not supported in CLI]\n');
      break;
    case 'finish':
      // `cf_agent_use_chat_response.done` handles the trailing newline.
      break;
    case 'error': {
      const text =
        typeof event.errorText === 'string'
          ? event.errorText
          : JSON.stringify(event);
      stderr.write(`\n[stream error: ${text}]\n`);
      break;
    }
    default:
      // Forward-compatible: silently ignore unknown event types.
      break;
  }
}

async function startRepl(): Promise<void> {
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  while (true) {
    let line: string;
    try {
      line = (await rl.question('you> ')).trim();
    } catch {
      break;
    }
    if (!line) continue;
    if (line === '.exit' || line === '.quit') {
      ws.close();
      break;
    }
    if (line === '.reset') {
      ws.send(JSON.stringify({ type: 'cf_agent_chat_clear' }));
      continue;
    }
    if (line === '.help') {
      showHelp();
      continue;
    }
    const requestId = crypto.randomUUID();
    const userMessageId = crypto.randomUUID();
    // The server parses `init.body` as JSON and pulls out `messages` +
    // `clientTools` + `trigger` + `...customBody`. We send a single
    // user UIMessage with a `text` part — that matches what
    // `useAgentChat` produces via the AI SDK's `sendMessage`.
    const body = JSON.stringify({
      messages: [
        {
          id: userMessageId,
          role: 'user',
          parts: [{ type: 'text', text: line }],
        },
      ],
      trigger: 'submit-message',
    });
    ws.send(
      JSON.stringify({
        type: 'cf_agent_use_chat_request',
        id: requestId,
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        },
      }),
    );
  }
  rl.close();
}
