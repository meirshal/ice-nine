/**
 * Parsing helpers for Flue `AttachedAgentEvent`s consumed by the agent chat
 * route. Extracted from the route so the shapes can be regression-tested
 * against events captured from a real deployed agent — the AskUserQuestion
 * panel once silently never rendered because the tool's wire schema was
 * empty and the model improvised a flat argument shape this guard rejects.
 */

export type AskQuestion = {
  question: string;
  header: string;
  multiSelect: boolean;
  options: Array<{ label: string; description: string; preview?: string }>;
};

interface ToolStartLike {
  type?: unknown;
  toolName?: unknown;
  args?: unknown;
}

/**
 * Returns the structured questions array when the event is a well-formed
 * AskUserQuestion tool_start, or null when it isn't (wrong event type, wrong
 * tool, or a malformed/flat argument shape — the caller lets those fall
 * through to the plain-text transcript instead of rendering the panel).
 */
export function parseAskUserQuestions(event: ToolStartLike): AskQuestion[] | null {
  if (
    event.type === 'tool_start' &&
    event.toolName === 'AskUserQuestion' &&
    event.args &&
    typeof event.args === 'object' &&
    Array.isArray((event.args as { questions?: unknown }).questions)
  ) {
    return (event.args as { questions: AskQuestion[] }).questions;
  }
  return null;
}
