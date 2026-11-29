/**
 * Tests for the Neon API client. We mock global fetch and assert:
 *   - createBranch posts to the right URL with the expected body shape.
 *   - deleteBranch DELETEs the right URL.
 *   - findBranchByName GETs and matches by name.
 *   - Missing NEON_API_KEY throws.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createBranch,
  deleteBranch,
  findBranchByName,
} from '../src/lib/neon-api.js';

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_KEY = process.env.NEON_API_KEY;

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  process.env.NEON_API_KEY = 'test-key';
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_KEY === undefined) delete process.env.NEON_API_KEY;
  else process.env.NEON_API_KEY = ORIGINAL_KEY;
});

describe('createBranch', () => {
  it('POSTs to /projects/{pid}/branches with correct body', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    mockFetch((url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response(
        JSON.stringify({
          branch: { id: 'br-1', name: 'preview/preview-pr-42' },
          endpoints: [{ host: 'ep.neon.tech' }],
          connection_uris: [{ connection_uri: 'postgres://x' }],
        }),
        { status: 200 },
      );
    });

    const branch = await createBranch({
      projectId: 'proj-abc',
      name: 'preview/preview-pr-42',
      parent: 'main',
    });

    expect(capturedUrl).toContain('/projects/proj-abc/branches');
    expect(capturedInit?.method).toBe('POST');
    const body = JSON.parse(String(capturedInit?.body));
    expect(body.branch.name).toBe('preview/preview-pr-42');
    expect(body.branch.parent_id).toBe('main');
    expect(branch.id).toBe('br-1');
    expect(branch.host).toBe('ep.neon.tech');
    expect(branch.connectionUri).toBe('postgres://x');
  });

  it('throws when NEON_API_KEY is missing', async () => {
    delete process.env.NEON_API_KEY;
    await expect(createBranch({ projectId: 'p', name: 'n' })).rejects.toThrow(/NEON_API_KEY/);
  });

  it('throws on non-2xx', async () => {
    mockFetch(() => new Response('boom', { status: 500 }));
    await expect(createBranch({ projectId: 'p', name: 'n' })).rejects.toThrow(/500/);
  });
});

describe('deleteBranch', () => {
  it('DELETEs /projects/{pid}/branches/{bid}', async () => {
    let capturedUrl = '';
    let capturedMethod = '';
    mockFetch((url, init) => {
      capturedUrl = url;
      capturedMethod = init?.method ?? 'GET';
      return new Response('', { status: 200 });
    });

    await deleteBranch('proj-abc', 'br-1');
    expect(capturedUrl).toContain('/projects/proj-abc/branches/br-1');
    expect(capturedMethod).toBe('DELETE');
  });

  it('treats 404 as a no-op (idempotent delete)', async () => {
    mockFetch(() => new Response('not found', { status: 404 }));
    await expect(deleteBranch('p', 'b')).resolves.toBeUndefined();
  });
});

describe('findBranchByName', () => {
  it('returns the branch when name matches', async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            branches: [
              { id: 'b1', name: 'main' },
              { id: 'b2', name: 'preview/preview-pr-42' },
            ],
          }),
          { status: 200 },
        ),
    );
    const branch = await findBranchByName('p', 'preview/preview-pr-42');
    expect(branch).toEqual({ id: 'b2', name: 'preview/preview-pr-42' });
  });

  it('returns null when no match', async () => {
    mockFetch(
      () => new Response(JSON.stringify({ branches: [] }), { status: 200 }),
    );
    const branch = await findBranchByName('p', 'nope');
    expect(branch).toBeNull();
  });
});
