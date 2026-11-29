/**
 * Unit tests for `fetch-claude-tickets`.
 *
 * The Linear API is mocked end-to-end via a stub `fetch` implementation —
 * no network access. We assert on:
 *   1. Authorization header + GraphQL body shape.
 *   2. Filter passes state + team id correctly.
 *   3. Output transform: identifier → id, plus title + url passthrough.
 *   4. Linear `errors[]` surface as a thrown Error.
 *   5. Non-2xx HTTP surfaces as a thrown Error.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  fetchClaudeTickets,
  TICKETS_QUERY,
} from '../src/commands/fetch-claude-tickets.js';

function makeOkResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fetchClaudeTickets', () => {
  it('sends the documented GraphQL query + auth header and transforms nodes', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL, _init?: RequestInit) =>
      makeOkResponse({
        data: {
          issues: {
            nodes: [
              {
                id: 'uuid-1',
                identifier: 'ENG-123',
                title: 'Do the thing',
                url: 'https://linear.app/x/issue/ENG-123',
              },
              {
                id: 'uuid-2',
                identifier: 'ENG-124',
                title: 'Other thing',
                url: 'https://linear.app/x/issue/ENG-124',
              },
            ],
          },
        },
      }),
    ) as unknown as typeof fetch;

    const out = await fetchClaudeTickets({
      apiKey: 'lin_api_test',
      state: 'Ready for Claude',
      teamId: 'team-xyz',
      limit: 5,
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const [url, init] = call as [string, RequestInit];
    expect(url).toBe('https://api.linear.app/graphql');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('lin_api_test');
    expect(headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(init.body as string) as {
      query: string;
      variables: { filter: Record<string, unknown>; first: number };
    };
    expect(body.query).toBe(TICKETS_QUERY);
    expect(body.variables.first).toBe(5);
    expect(body.variables.filter).toEqual({
      state: { name: { eq: 'Ready for Claude' } },
      team: { id: { eq: 'team-xyz' } },
    });

    expect(out).toEqual([
      {
        id: 'ENG-123',
        title: 'Do the thing',
        url: 'https://linear.app/x/issue/ENG-123',
      },
      {
        id: 'ENG-124',
        title: 'Other thing',
        url: 'https://linear.app/x/issue/ENG-124',
      },
    ]);
  });

  it('omits the team filter when no teamId is given', async () => {
    let capturedBody: { variables: { filter: Record<string, unknown> } } | undefined;
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      capturedBody = JSON.parse(init!.body as string);
      return makeOkResponse({ data: { issues: { nodes: [] } } });
    }) as unknown as typeof fetch;

    const out = await fetchClaudeTickets({
      apiKey: 'lin_api_test',
      fetchImpl,
    });

    expect(out).toEqual([]);
    expect(capturedBody?.variables.filter).toEqual({
      state: { name: { eq: 'Ready for Claude' } },
    });
  });

  it('throws when Linear returns a GraphQL error', async () => {
    const fetchImpl = (async () =>
      makeOkResponse({
        errors: [{ message: 'something is wrong' }],
      })) as unknown as typeof fetch;

    await expect(
      fetchClaudeTickets({ apiKey: 'lin_api_test', fetchImpl }),
    ).rejects.toThrow(/something is wrong/);
  });

  it('throws when the HTTP response is non-2xx', async () => {
    const fetchImpl = (async () =>
      new Response('forbidden', { status: 403, statusText: 'Forbidden' })) as unknown as typeof fetch;

    await expect(
      fetchClaudeTickets({ apiKey: 'lin_api_test', fetchImpl }),
    ).rejects.toThrow(/403 Forbidden/);
  });
});
