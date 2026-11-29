/**
 * Unit tests for the connector's `hydrateFromBucket` helper — seeds the
 * DO-SQLite workspace from an R2 bucket before a workflow runs.
 *
 * The R2 binding itself can't be exercised from Node-env vitest, so the
 * bucket is faked at the interface boundary (list pagination + get). What
 * these tests pin down: prefix stripping, directory-key skipping, multi-page
 * cursor handling, the truncated-without-cursor guard, and key absolutization.
 */
import { describe, expect, it, vi } from 'vitest';
import { hydrateFromBucket } from '../src/connectors/cloudflare-shell';

interface FakeObject {
  key: string;
  body?: string;
}

function makeBucket(pages: FakeObject[][]) {
  const bodies = new Map<string, string>();
  for (const page of pages) {
    for (const o of page) if (o.body !== undefined) bodies.set(o.key, o.body);
  }
  let call = 0;
  return {
    list: vi.fn(async () => {
      const idx = call++;
      const objects = (pages[idx] ?? []).map((o) => ({ key: o.key }));
      const truncated = idx < pages.length - 1;
      return { objects, truncated, cursor: truncated ? `cursor-${idx}` : undefined };
    }),
    get: vi.fn(async (key: string) => {
      const body = bodies.get(key);
      if (body === undefined) return null;
      return { arrayBuffer: async () => new TextEncoder().encode(body).buffer };
    }),
  } as unknown as R2Bucket;
}

function makeWorkspace() {
  const files = new Map<string, string>();
  return {
    files,
    workspace: {
      writeFileBytes: vi.fn(async (path: string, bytes: Uint8Array) => {
        files.set(path, new TextDecoder().decode(bytes));
      }),
    } as never,
  };
}

describe('hydrateFromBucket', () => {
  it('writes every object to an absolutized workspace path', async () => {
    const bucket = makeBucket([
      [
        { key: 'readme.md', body: 'hello' },
        { key: 'docs/guide.md', body: 'guide' },
      ],
    ]);
    const { workspace, files } = makeWorkspace();
    const seeded = await hydrateFromBucket(workspace, bucket);
    expect(seeded).toBe(2);
    expect(files.get('/readme.md')).toBe('hello');
    expect(files.get('/docs/guide.md')).toBe('guide');
  });

  it('strips the configured prefix and skips directory placeholder keys', async () => {
    const bucket = makeBucket([
      [
        { key: 'seed/', body: '' }, // directory placeholder → skipped
        { key: 'seed/a.txt', body: 'A' },
        { key: 'seed/sub/b.txt', body: 'B' },
      ],
    ]);
    const { workspace, files } = makeWorkspace();
    const seeded = await hydrateFromBucket(workspace, bucket, { prefix: 'seed/' });
    expect(seeded).toBe(2);
    expect([...files.keys()].sort()).toEqual(['/a.txt', '/sub/b.txt']);
  });

  it('follows the cursor across multiple pages', async () => {
    const bucket = makeBucket([
      [{ key: 'p1.txt', body: '1' }],
      [{ key: 'p2.txt', body: '2' }],
      [{ key: 'p3.txt', body: '3' }],
    ]);
    const { workspace, files } = makeWorkspace();
    const seeded = await hydrateFromBucket(workspace, bucket);
    expect(seeded).toBe(3);
    expect(files.size).toBe(3);
    expect((bucket.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(3);
  });

  it('throws when a truncated listing has no cursor', async () => {
    const bucket = {
      list: async () => ({ objects: [], truncated: true, cursor: undefined }),
      get: async () => null,
    } as unknown as R2Bucket;
    const { workspace } = makeWorkspace();
    await expect(hydrateFromBucket(workspace, bucket)).rejects.toThrow(/cursor/);
  });

  it('skips objects whose body is gone between list and get', async () => {
    const bucket = makeBucket([
      [
        { key: 'kept.txt', body: 'kept' },
        { key: 'vanished.txt' }, // no body → get() returns null
      ],
    ]);
    const { workspace, files } = makeWorkspace();
    const seeded = await hydrateFromBucket(workspace, bucket);
    expect(seeded).toBe(1);
    expect([...files.keys()]).toEqual(['/kept.txt']);
  });
});
