/**
 * `sdlc fetch-claude-tickets [limit]` — query Linear for tickets in a given
 * state and emit a JSON array of `{ id, title, url }` to stdout.
 *
 * Used by `.github/workflows/implement-tickets.yml` to feed Claude the next
 * batch of issues to implement. The workflow consumes the JSON array as a
 * GHA matrix input.
 *
 * Env:
 *   - `LINEAR_API_KEY` (required) — Linear personal API key.
 *   - `LINEAR_TEAM_ID` (optional)  — falls back to the `--team-id` flag.
 *
 * Flags:
 *   - `--state <name>`   default `"Ready for Claude"`
 *   - `--team-id <id>`   defaults to `LINEAR_TEAM_ID` env
 *   - `--limit <N>`      default 10 (positional `[limit]` also supported)
 *
 * Output: JSON array on stdout. All log lines go to stderr so callers can
 * pipe stdout into `jq` or a GitHub Actions output.
 */
import { Command } from 'commander';
import { logger } from '../lib/logger.js';

export interface LinearTicket {
  id: string;
  title: string;
  url: string;
}

export interface FetchClaudeTicketsOpts {
  apiKey: string;
  state?: string;
  teamId?: string;
  limit?: number;
  /** Injected for tests so we don't hit the network. Defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Linear GraphQL endpoint. Overridable for tests. */
  endpoint?: string;
}

const DEFAULT_STATE = 'Ready for Claude';
const DEFAULT_LIMIT = 10;
const DEFAULT_ENDPOINT = 'https://api.linear.app/graphql';

/**
 * The GraphQL query we send. Filtering by state name (string-eq) and
 * (optionally) team id. We only request the fields we emit.
 */
export const TICKETS_QUERY = `query FetchClaudeTickets($filter: IssueFilter, $first: Int!) {
  issues(filter: $filter, first: $first) {
    nodes {
      id
      identifier
      title
      url
    }
  }
}`;

interface LinearIssueNode {
  id: string;
  identifier: string;
  title: string;
  url: string;
}

interface LinearResponse {
  data?: { issues?: { nodes?: LinearIssueNode[] } };
  errors?: Array<{ message: string }>;
}

/**
 * Core implementation, separated from the CLI so tests can drive it directly.
 *
 * Returns the array that will be written to stdout. Throws on Linear error
 * or HTTP non-2xx so the caller can surface it.
 */
export async function fetchClaudeTickets(
  opts: FetchClaudeTicketsOpts,
): Promise<LinearTicket[]> {
  const state = opts.state ?? DEFAULT_STATE;
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const filter: Record<string, unknown> = {
    state: { name: { eq: state } },
  };
  if (opts.teamId) {
    filter.team = { id: { eq: opts.teamId } };
  }

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: opts.apiKey,
    },
    body: JSON.stringify({
      query: TICKETS_QUERY,
      variables: { filter, first: limit },
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '<unreadable>');
    throw new Error(
      `Linear API responded ${response.status} ${response.statusText}: ${text}`,
    );
  }

  const json = (await response.json()) as LinearResponse;
  if (json.errors && json.errors.length > 0) {
    throw new Error(`Linear API error: ${json.errors.map((e) => e.message).join('; ')}`);
  }

  const nodes = json.data?.issues?.nodes ?? [];
  return nodes.map((n) => ({
    id: n.identifier,
    title: n.title,
    url: n.url,
  }));
}

export function registerFetchClaudeTicketsCommand(program: Command): void {
  program
    .command('fetch-claude-tickets')
    .description('Fetch Linear tickets in a given state and emit JSON to stdout')
    .argument('[limit]', 'max tickets to return (overrides --limit)', (v) => parseInt(v, 10))
    .option('--state <name>', 'Linear workflow-state name', DEFAULT_STATE)
    .option('--team-id <id>', 'Linear team id (defaults to LINEAR_TEAM_ID env)')
    .option('--limit <N>', 'max tickets to return', (v) => parseInt(v, 10), DEFAULT_LIMIT)
    .action(
      async (
        positionalLimit: number | undefined,
        opts: { state: string; teamId?: string; limit: number },
      ) => {
        const apiKey = process.env.LINEAR_API_KEY;
        if (!apiKey) {
          logger.error('fetch-claude-tickets: LINEAR_API_KEY is not set');
          process.exitCode = 1;
          return;
        }

        const teamId = opts.teamId ?? process.env.LINEAR_TEAM_ID;
        const limit = positionalLimit ?? opts.limit;

        try {
          const tickets = await fetchClaudeTickets({
            apiKey,
            state: opts.state,
            teamId,
            limit,
          });
          process.stdout.write(`${JSON.stringify(tickets)}\n`);
          logger.success('fetch-claude-tickets: returned tickets', {
            count: tickets.length,
            state: opts.state,
          });
        } catch (err) {
          logger.error('fetch-claude-tickets failed', {
            error: err instanceof Error ? err.message : String(err),
          });
          process.exitCode = 1;
        }
      },
    );
}
