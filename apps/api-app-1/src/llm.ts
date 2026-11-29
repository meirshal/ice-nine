/**
 * LLM integration stub.
 *
 * The AWS source app used Bedrock via `@aws-sdk/client-bedrock-runtime`. The CF
 * port does NOT include that yet — when a replacement is chosen (Workers AI,
 * Anthropic API direct, or any other vendor), wire it here.
 *
 * TODO(cf-port): implement an actual LLM call. Until then, the support route
 * returns a stub response so consumers can integrate against the API surface.
 */

import type { Env } from './env';

export type LlmRequest = {
  prompt: string;
  meta?: Record<string, unknown>;
};

export type LlmResponse = {
  reply: string;
  model: string;
};

export async function invokeLlm(
  _env: Env,
  _req: LlmRequest,
): Promise<LlmResponse> {
  // Placeholder — no network call. Once wired:
  //   const result = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', { … });
  //   return { reply: result.response, model: '...' };
  return {
    reply: 'Hello from LLM (not implemented)',
    model: 'stub',
  };
}
