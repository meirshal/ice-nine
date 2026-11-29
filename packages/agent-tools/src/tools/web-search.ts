import { z } from 'zod';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

const BRAVE_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';
const DEFAULT_MAX_RESULTS = 10;

export interface WebSearchOptions {
  /** Brave Search API key (X-Subscription-Token). */
  apiKey: string;
  /** Cap on results returned. Default: 10. */
  maxResults?: number;
}

export function webSearchTool(opts: WebSearchOptions) {
  const apiKey = opts.apiKey;
  const maxResults = opts.maxResults ?? DEFAULT_MAX_RESULTS;
  if (!apiKey) throw new Error('webSearchTool: apiKey is required');

  return defineStructuredTool({
    name: 'WebSearch',
    description:
      'Search the web for a query and return ranked results (title, url, snippet). Use allowed_domains / blocked_domains to constrain the result set.',
    parameters: z.object({
      query: z.string(),
      allowed_domains: z.array(z.string()).optional(),
      blocked_domains: z.array(z.string()).optional(),
    }),
    execute: ({ query, allowed_domains, blocked_domains }) =>
      safeExecute(async () => {
        const url = `${BRAVE_ENDPOINT}?q=${encodeURIComponent(query)}&count=${maxResults}`;
        const upstream = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'X-Subscription-Token': apiKey,
          },
        });
        if (!upstream.ok) {
          return {
            error: `WebSearch failed: ${upstream.status} ${upstream.statusText}`,
          };
        }
        const data = (await upstream.json()) as {
          web?: { results?: Array<{ title: string; url: string; description?: string }> };
        };
        const raw = data.web?.results ?? [];
        const allowed = allowed_domains?.map((d: string) => d.toLowerCase());
        const blocked = blocked_domains?.map((d: string) => d.toLowerCase());
        const filtered = raw.filter((r) => {
          const host = (() => {
            try {
              return new URL(r.url).hostname.toLowerCase();
            } catch {
              return '';
            }
          })();
          if (allowed && !allowed.some((d: string) => host === d || host.endsWith('.' + d))) return false;
          if (blocked && blocked.some((d: string) => host === d || host.endsWith('.' + d))) return false;
          return true;
        });
        return {
          query,
          results: filtered.slice(0, maxResults).map((r) =>
            r.description ? { title: r.title, url: r.url, snippet: r.description } : { title: r.title, url: r.url },
          ),
        };
      }),
  });
}
