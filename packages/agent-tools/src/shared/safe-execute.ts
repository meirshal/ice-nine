import type { ToolErrorResult } from './path';

/**
 * Wraps a tool's execute body so that any thrown exception is converted to a
 * structured error result. Use as:
 *
 *   execute: (args) => safeExecute(() => actualImpl(args))
 */
export async function safeExecute<T>(
  fn: () => Promise<T | ToolErrorResult>,
): Promise<T | ToolErrorResult> {
  try {
    return await fn();
  } catch (e) {
    return { error: `Tool crashed: ${e instanceof Error ? e.message : String(e)}` };
  }
}
