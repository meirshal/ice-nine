/** Result type used by tools when an operation fails. */
export type ToolErrorResult = { error: string };

/**
 * Normalizes a workspace-relative path and rejects anything that would escape
 * the workspace root (`..` segments).
 *
 * Returns the canonical path on success, or a `{ error }` result that tools
 * can pass through verbatim to the LLM.
 */
export function safeWorkspacePath(input: string): string | ToolErrorResult {
  if (typeof input !== 'string' || input.length === 0) {
    return { error: 'Path is empty' };
  }
  const segments = input.split('/').filter((s) => s.length > 0 && s !== '.');
  for (const s of segments) {
    if (s === '..') return { error: `Path escapes workspace root: ${input}` };
  }
  return '/' + segments.join('/');
}
