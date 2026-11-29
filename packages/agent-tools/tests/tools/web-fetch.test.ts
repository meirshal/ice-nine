import { describe, it, expect, vi, afterEach } from 'vitest';
import { webFetchTool, isBlockedHost } from '../../src/tools/web-fetch';

async function call(tool: ReturnType<typeof webFetchTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('webFetchTool', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('fetches the URL, sends content + prompt to Anthropic, returns the answer', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === 'https://example.com/page') {
        return new Response('<html><body>Hello world.</body></html>', {
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url === 'https://api.anthropic.com/v1/messages') {
        return new Response(
          JSON.stringify({ content: [{ type: 'text', text: 'The page greets the world.' }] }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof globalThis.fetch;

    const result = await call(webFetchTool({ apiKey: 'fake-key' }), {
      url: 'https://example.com/page',
      prompt: 'What does this page say?',
    });
    expect(result).toEqual({
      url: 'https://example.com/page',
      answer: 'The page greets the world.',
    });

    // Confirm Anthropic call shape
    const anthropicCall = calls.find((c) => c.url === 'https://api.anthropic.com/v1/messages')!;
    const body = JSON.parse(anthropicCall.init!.body as string);
    expect(body.model).toBe('claude-haiku-4-5');
    expect(body.messages[0].content).toContain('What does this page say?');
    expect(body.messages[0].content).toContain('Hello world.');
  });

  it('rejects non-http(s) URLs', async () => {
    const result = await call(webFetchTool({ apiKey: 'fake-key' }), {
      url: 'file:///etc/passwd',
      prompt: 'show',
    });
    expect(result).toEqual({ error: expect.stringContaining('http') });
  });

  it('returns error on non-2xx fetch', async () => {
    globalThis.fetch = vi.fn(async () => new Response('Not Found', { status: 404 })) as unknown as typeof globalThis.fetch;
    const result = await call(webFetchTool({ apiKey: 'fake-key' }), {
      url: 'https://example.com/missing',
      prompt: 'x',
    });
    expect(result).toEqual({ error: expect.stringContaining('404') });
  });

  it('refuses SSRF targets without making any network call', async () => {
    const targets = [
      'http://169.254.169.254/', // cloud metadata (link-local)
      'http://127.0.0.1/', // loopback
      'http://10.0.0.5/', // private /8
      'http://localhost/', // loopback name
      'http://db.internal/', // internal suffix
    ];
    for (const url of targets) {
      const spy = vi.fn(async () => new Response('should not be reached'));
      globalThis.fetch = spy as unknown as typeof globalThis.fetch;
      const result = await call(webFetchTool({ apiKey: 'fake-key' }), { url, prompt: 'x' });
      expect(result).toEqual({ error: expect.stringContaining('private/reserved host') });
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('re-validates redirect hops against the SSRF guard', async () => {
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url === 'https://example.com/redir') {
        return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof globalThis.fetch;
    const result = await call(webFetchTool({ apiKey: 'fake-key' }), {
      url: 'https://example.com/redir',
      prompt: 'x',
    });
    expect(result).toEqual({ error: expect.stringContaining('private/reserved host') });
  });

  it('aborts and errors when the body exceeds the size cap', async () => {
    // Emit ~6MB in chunks via a ReadableStream so the cap is hit mid-stream.
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url === 'https://example.com/big') {
        const chunk = new Uint8Array(1_000_000); // 1MB of zeros
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent >= 6) {
              controller.close();
              return;
            }
            sent++;
            controller.enqueue(chunk);
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/plain' } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof globalThis.fetch;
    const result = await call(webFetchTool({ apiKey: 'fake-key' }), {
      url: 'https://example.com/big',
      prompt: 'x',
    });
    expect(result).toEqual({ error: expect.stringContaining('5MB cap') });
  });
});

describe('isBlockedHost', () => {
  it('blocks loopback, private, reserved, link-local and internal hosts', () => {
    for (const h of [
      'localhost',
      'app.internal',
      'db.local',
      '127.0.0.1',
      '127.5.5.5',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.5',
    ]) {
      expect(isBlockedHost(h), `${h} should be blocked`).toBe(true);
    }
  });

  it('handles bracketed IPv6 hosts', () => {
    expect(isBlockedHost('[::1]')).toBe(true);
    expect(isBlockedHost('[fe80::1]')).toBe(true);
  });

  it('allows normal public hosts and public IPs', () => {
    for (const h of ['example.com', 'api.anthropic.com', '8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111']) {
      expect(isBlockedHost(h), `${h} should be allowed`).toBe(false);
    }
  });
});
