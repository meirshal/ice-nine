/**
 * Pure mapping from Flue run events (GET /agent/runs/:id/events) to the
 * progress-feed items the /review trigger panel renders. Kept out
 * of the route so it's unit-testable without polling machinery.
 */
export interface RunEvent {
  type: string;
  eventIndex?: number;
  message?: string;
  toolName?: string;
  args?: Record<string, unknown>;
  /** thinking_delta */
  delta?: string;
  /** thinking_end — the full text of the finished thinking segment */
  content?: string;
  [k: string]: unknown;
}

export interface FeedItem {
  key: string;
  kind: 'phase' | 'tool' | 'thinking' | 'turn';
  label: string;
  /** Thinking items only: the accumulated thinking-token text, rendered
   * collapsed by default behind an AI Elements Reasoning disclosure. */
  detail?: string;
}

/** The slice of a Flue run record the polling loop decides on. */
export interface RunRecordLite {
  status?: string;
  isError?: boolean;
}

/** Terminal-state classification for a polled run record (fresh-eyes Q1:
 * the trigger loop must not install its interval when the FIRST poll
 * already saw a terminal run — a re-installed interval re-executes the
 * completion branch and double-revalidates). */
export function runOutcome(rec: RunRecordLite): 'running' | 'completed' | 'error' {
  if (rec.status === 'completed' && !rec.isError) return 'completed';
  if (rec.isError || rec.status === 'errored') return 'error';
  return 'running';
}

/** Human-readable labels for the workflow's own log lines. */
const LOG_LABELS: Record<string, string> = {
  'order_extraction.start': 'Run started',
  'order_extraction.hydrated': 'Workspace seeded from R2',
  'order_extraction.seeded_fixtures': 'Workspace seeded from committed fixtures',
  'order_extraction.hydrate_skipped': 'R2 hydration skipped',
  'order_extraction.pdf_missing': 'No PDF found in workspace',
  'order_extraction.review_write_failed': 'Review write failed',
  'order_extraction.complete': 'Extraction complete',
};

function toolArgSummary(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  for (const k of ['file_path', 'path', 'pattern', 'url', 'command']) {
    const v = args[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return '';
}

/**
 * Filters the raw event stream down to the human-interesting feed:
 * workflow log lines, tool executions, thinking markers (deduped when
 * consecutive), and turn completions. Everything else (message deltas,
 * operation bookkeeping) is noise at this altitude.
 */
export function eventFeed(events: RunEvent[]): FeedItem[] {
  const items: FeedItem[] = [];
  // Consecutive thinking segments collapse into ONE feed item; per item we
  // track finished segments (`committed`, authoritative text from
  // thinking_end) plus the currently-streaming segment (`buf`, accumulated
  // thinking_delta tokens). Any non-thinking item closes the run.
  let thinking: { item: FeedItem; committed: string[]; buf: string } | null = null;
  const renderThinking = () => {
    if (!thinking) return;
    thinking.item.detail = [...thinking.committed, thinking.buf].filter(Boolean).join('\n\n');
  };

  for (const e of events) {
    const key = `e${e.eventIndex ?? items.length}`;
    switch (e.type) {
      case 'log': {
        const label = typeof e.message === 'string' ? (LOG_LABELS[e.message] ?? e.message) : '';
        if (label) {
          items.push({ key, kind: 'phase', label });
          thinking = null;
        }
        break;
      }
      case 'tool_execution_start': {
        const name = typeof e.toolName === 'string' ? e.toolName : 'tool';
        const arg = toolArgSummary(e.args);
        items.push({ key, kind: 'tool', label: arg ? `${name} ${arg}` : name });
        thinking = null;
        break;
      }
      case 'thinking_start': {
        if (thinking && items[items.length - 1] === thinking.item) {
          thinking.buf = ''; // new segment, same collapsed item
        } else {
          const item: FeedItem = { key, kind: 'thinking', label: 'Thinking…', detail: '' };
          items.push(item);
          thinking = { item, committed: [], buf: '' };
        }
        break;
      }
      case 'thinking_delta': {
        if (thinking && typeof e.delta === 'string') {
          thinking.buf += e.delta;
          renderThinking();
        }
        break;
      }
      case 'thinking_end': {
        if (thinking) {
          // thinking_end.content is the authoritative full segment text —
          // prefer it over the accumulated deltas (identical in practice,
          // but survives any missed delta events).
          thinking.committed.push(typeof e.content === 'string' ? e.content : thinking.buf);
          thinking.buf = '';
          renderThinking();
        }
        break;
      }
      case 'turn_end':
        items.push({ key, kind: 'turn', label: 'Model turn completed' });
        thinking = null;
        break;
      default:
        break;
    }
  }
  return items;
}
