import { describe, it, expect, vi, afterEach } from 'vitest';
import { webSearchTool } from '../../src/tools/web-search';

async function call(tool: ReturnType<typeof webSearchTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('webSearchTool (Brave)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('hits the Brave API with the subscription header and returns ranked results', async () => {
    let observedUrl = '';
    let observedHeaders: Record<string, string> = {};
    globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
      observedUrl = String(input);
      observedHeaders = (init?.headers as Record<string, string>) ?? {};
      return new Response(
        JSON.stringify({
          web: {
            results: [
              { title: 'Result A', url: 'https://a.example', description: 'snip A' },
              { title: 'Result B', url: 'https://b.example' },
            ],
          },
        }),
      );
    }) as unknown as typeof globalThis.fetch;

    const result = await call(webSearchTool({ apiKey: 'fake-brave' }), { query: 'flue' });
    expect(observedUrl).toContain('https://api.search.brave.com/res/v1/web/search');
    expect(observedUrl).toContain('q=flue');
    expect(observedHeaders['X-Subscription-Token']).toBe('fake-brave');
    expect(result).toEqual({
      query: 'flue',
      results: [
        { title: 'Result A', url: 'https://a.example', snippet: 'snip A' },
        { title: 'Result B', url: 'https://b.example' },
      ],
    });
  });

  it('filters by allowed_domains', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          web: {
            results: [
              { title: 'A', url: 'https://allow.example/p' },
              { title: 'B', url: 'https://block.example/p' },
            ],
          },
        }),
      ),
    ) as unknown as typeof globalThis.fetch;
    const result = await call(webSearchTool({ apiKey: 'k' }), {
      query: 'x',
      allowed_domains: ['allow.example'],
    });
    expect((result as { results: unknown[] }).results).toHaveLength(1);
  });

  it('returns error on non-2xx', async () => {
    globalThis.fetch = vi.fn(async () => new Response('nope', { status: 403 })) as unknown as typeof globalThis.fetch;
    const result = await call(webSearchTool({ apiKey: 'k' }), { query: 'x' });
    expect(result).toEqual({ error: expect.stringContaining('403') });
  });
});
