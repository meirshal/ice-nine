/**
 * Chat agent definition — Flue `createAgent` initializer.
 *
 * Provides the basic tool palette from @ice-nine/agent-tools plus the
 * codemode `code` tool from the cloudflare-shell connector. WebFetch is
 * always on (uses ANTHROPIC_API_KEY for the Haiku extraction). WebSearch
 * is on when BRAVE_SEARCH_API_KEY is set. AskUserQuestion is always on
 * for the chat surface.
 *
 * Note: Flue 0.9.x `AgentRuntimeConfig.tools` is a `ToolDefinition[]` array,
 * so `basicTools(workspace)` (which returns a named map) is flattened with
 * `Object.values(...)` before being concatenated with the rest.
 *
 * `buildChatAgentConfig(env, workspace)` is the extracted,
 * behavior-preserving core: the same model/tools/sandbox construction the
 * production `createAgent` default export always used, now callable with an
 * arbitrary `Workspace` — this is what lets the eval-run replay harness
 * (`@ice-nine/feedback-runtime`) hand it an ISOLATED, namespaced replay
 * workspace instead of `getDefaultWorkspace()`'s live one. The production path
 * (`createAgent` below) is unchanged apart from delegating to this function
 * with `getDefaultWorkspace()`.
 */
import { createAgent } from '@flue/runtime';
import type { AgentRouteHandler, AgentRuntimeConfig, AgentWebSocketHandler } from '@flue/runtime';
import {
  askUserQuestionTool,
  basicTools,
  webFetchTool,
  webSearchTool,
} from '@ice-nine/agent-tools';
import type { Workspace } from '@cloudflare/shell';
import { getDefaultWorkspace, getShellSandbox } from '../connectors/cloudflare-shell';
import {
  instanceIdMatchesPrincipal,
  principalKeyFromSub,
  verifyAccess,
} from '../lib/access';
import type { Env } from '../env';

const DEFAULT_MODEL = 'anthropic/claude-sonnet-4-5';

// Flue's CLI-generated entry only enables a transport when the agent module
// exports its middleware gate: `route` for direct HTTP, `websocket` for the
// WS protocol web-app-1's createFlueClient uses. Both gates are Hono
// middleware `(c, next)` — `c.req.param('id')` is the chat DO instance id from
// the path (`/agents/chat/<id>`), `c.req.raw` carries the forwarded headers.
//
// Defense-in-depth: even though CF Access gates the front door, the
// instance id is a CLIENT-CONTROLLED string, so a naive pass-through lets any
// authenticated user attach to another user's conversation DO. We therefore
// (1) verify the CF Access JWT here and (2) require the instance id's principal
// component (`<principalKey>__<slug>`) to match the verified caller.
async function guardChatInstance(
  c: Parameters<AgentRouteHandler>[0],
): Promise<Response | null> {
  const env = c.env as Env;
  const payload = await verifyAccess(c.req.raw, env);
  if (!payload) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  const instanceId = c.req.param('id') ?? '';
  const principalKey = principalKeyFromSub(
    typeof payload.sub === 'string' ? payload.sub : undefined,
  );
  if (!instanceIdMatchesPrincipal(instanceId, principalKey)) {
    return c.json({ error: 'forbidden: conversation does not belong to caller' }, 403);
  }
  return null;
}

export const route: AgentRouteHandler = async (c, next) => {
  const denied = await guardChatInstance(c);
  return denied ?? next();
};

export const websocket: AgentWebSocketHandler = async (c, next) => {
  const denied = await guardChatInstance(c);
  return denied ?? next();
};

/**
 * Builds the chat agent's `AgentRuntimeConfig` for a given `env` + workspace.
 * Pure with respect to Cloudflare context — the caller supplies the
 * workspace (production: `getDefaultWorkspace()`; replay:
 * `runEpisode`'s isolated namespaced workspace) so this function itself
 * never reaches into `getCloudflareContext()`.
 */
export function buildChatAgentConfig(env: Env, workspace: Workspace): AgentRuntimeConfig {
  return {
    name: 'chat',
    description:
      "Default chat agent. Streams via Flue's WebSocket protocol at /agent/agents/chat/:id.",
    model: DEFAULT_MODEL,
    sandbox: getShellSandbox({ workspace, loader: env.LOADER }),
    tools: [
      ...Object.values(basicTools(workspace)),
      webFetchTool({ apiKey: env.ANTHROPIC_API_KEY }),
      askUserQuestionTool(),
      ...(env.BRAVE_SEARCH_API_KEY
        ? [webSearchTool({ apiKey: env.BRAVE_SEARCH_API_KEY })]
        : []),
    ],
  };
}

export default createAgent<unknown, Env>(({ env }) => buildChatAgentConfig(env, getDefaultWorkspace()));
