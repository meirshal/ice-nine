import { z } from 'zod';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

const MAX_BYTES = 5_000_000;
const DEFAULT_MODEL = 'claude-haiku-4-5';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

/**
 * Returns true when `hostname` (as produced by `new URL().hostname`) targets a
 * private, reserved, loopback, or link-local address and must NOT be fetched.
 * This is the SSRF guard: the tool is exposed to a prompt-influenceable agent,
 * so any request to internal infrastructure is an exfiltration primitive.
 *
 * `new URL().hostname` strips the brackets from an IPv6 literal, but we accept
 * bracketed input defensively as well.
 */
export function isBlockedHost(hostname: string): boolean {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  // Strip an IPv6 zone id (e.g. fe80::1%eth0) before classification.
  const zone = host.indexOf('%');
  if (zone !== -1) host = host.slice(0, zone);

  if (host === '' || host === 'localhost') return true;
  if (host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    return true;
  }

  if (isBlockedIPv4(host)) return true;
  if (isBlockedIPv6(host)) return true;
  return false;
}

function isBlockedIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const octets = m.slice(1).map((o) => Number(o));
  if (octets.some((o) => o > 255)) return true; // malformed → block
  const a = octets[0]!;
  const b = octets[1]!;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  return false;
}

function isBlockedIPv6(host: string): boolean {
  if (!host.includes(':')) return false;

  // Handle IPv4-mapped / -embedded forms (e.g. ::ffff:127.0.0.1, ::10.0.0.5).
  const lastColon = host.lastIndexOf(':');
  const tail = host.slice(lastColon + 1);
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(tail)) {
    return isBlockedIPv4(tail);
  }

  const v6 = host;
  if (v6 === '::1') return true; // loopback
  if (v6 === '::') return true; // unspecified
  const first = v6.split(':')[0] ?? '';
  const head = first === '' ? 0 : parseInt(first, 16);
  if (Number.isNaN(head)) return true; // malformed → block
  if ((head & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((head & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  return false;
}

/**
 * Reads a response body incrementally, decoding to text, and returns `null`
 * (after aborting the stream) as soon as the running byte count exceeds
 * `maxBytes`. This avoids buffering an oversized body into memory before the
 * size check — a memory-DoS vector on a prompt-influenceable tool.
 */
async function readCapped(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) {
    // No stream available: fall back to a buffered read, still enforcing the cap.
    const text = await res.text();
    return text.length > maxBytes ? null : text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
    return out;
  } finally {
    reader.releaseLock();
  }
}

export interface WebFetchOptions {
  /** Anthropic API key used for the Haiku extraction call. */
  apiKey: string;
  /** Override model. Default: claude-haiku-4-5. */
  model?: string;
  /** Per-call timeout for the upstream fetch. Default: 15s. */
  timeoutMs?: number;
}

export function webFetchTool(opts: WebFetchOptions) {
  const apiKey = opts.apiKey;
  const model = opts.model ?? DEFAULT_MODEL;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!apiKey) {
    throw new Error('webFetchTool: apiKey is required');
  }

  return defineStructuredTool({
    name: 'WebFetch',
    description:
      'Fetch the content of a URL and return an answer to the given prompt about the page. The content is processed by a small Claude model before returning, so the answer is focused rather than the raw HTML.',
    parameters: z.object({
      url: z.string(),
      prompt: z.string(),
    }),
    execute: ({ url, prompt }) =>
      safeExecute(async () => {
        if (!/^https?:\/\//i.test(url)) {
          return { error: `WebFetch only supports http(s) URLs (got ${url})` };
        }

        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeoutMs);
        let upstream: Response;
        try {
          // Follow redirects manually so every hop's host is re-validated
          // against the SSRF guard before we make the next request.
          let current = url;
          let hops = 0;
          for (;;) {
            let parsed: URL;
            try {
              parsed = new URL(current);
            } catch {
              return { error: `WebFetch: invalid URL (${current})` };
            }
            if (!/^https?:$/i.test(parsed.protocol)) {
              return { error: `WebFetch only supports http(s) URLs (got ${current})` };
            }
            if (isBlockedHost(parsed.hostname)) {
              return { error: `WebFetch: refusing to fetch private/reserved host (${parsed.hostname})` };
            }

            const res = await fetch(current, { signal: ac.signal, redirect: 'manual' });
            if (res.status >= 300 && res.status < 400 && res.headers.has('location')) {
              if (++hops > MAX_REDIRECTS) {
                return { error: `WebFetch: too many redirects (>${MAX_REDIRECTS})` };
              }
              current = new URL(res.headers.get('location')!, current).toString();
              // Drain the redirect body so the connection can be reused.
              await res.body?.cancel();
              continue;
            }
            upstream = res;
            break;
          }
        } finally {
          clearTimeout(timer);
        }
        if (!upstream.ok) {
          return { error: `WebFetch failed: ${upstream.status} ${upstream.statusText}` };
        }

        // Stream the body and abort once it exceeds the cap, instead of
        // buffering the whole (possibly attacker-controlled) response first.
        const body = await readCapped(upstream, MAX_BYTES);
        if (body === null) {
          return { error: `WebFetch: response exceeds 5MB cap (>${MAX_BYTES} bytes)` };
        }

        // Hand off to Haiku for extraction.
        const anthropic = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: 1024,
            messages: [
              {
                role: 'user',
                content: `${prompt}\n\nPage content from ${url}:\n${body}`,
              },
            ],
          }),
        });
        if (!anthropic.ok) {
          const text = await anthropic.text().catch(() => '');
          return {
            error: `WebFetch extraction failed: ${anthropic.status} ${anthropic.statusText} ${text.slice(0, 200)}`,
          };
        }
        const payload = (await anthropic.json()) as {
          content?: Array<{ type: string; text?: string }>;
        };
        const answer = payload.content?.find((c) => c.type === 'text')?.text ?? '';
        return { url, answer };
      }),
  });
}
