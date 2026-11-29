import { describe, expect, it, vi } from 'vitest';

// A real `@cloudflare/shell` `Workspace` needs a Durable Object SQL storage
// backend — not available in vitest. Mock the module so `workspace.ts`'s
// `new Workspace(...)` call resolves to a fake we can assert against; the
// `sql`/`namespace` constructor args and the `writeFile`/`writeFileBytes`/`rm`
// calls are exactly what `makeReplayWorkspace` is responsible for driving.
const writeFile = vi.fn(async (_path: string, _content: string) => {});
const writeFileBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
const rm = vi.fn(async (_path: string, _opts?: { recursive?: boolean; force?: boolean }) => {});
let lastConstructedWith: unknown;

vi.mock('@cloudflare/shell', () => {
  class FakeWorkspace {
    constructor(options: unknown) {
      lastConstructedWith = options;
    }
    writeFile = writeFile;
    writeFileBytes = writeFileBytes;
    rm = rm;
  }
  return { Workspace: FakeWorkspace };
});

const { makeReplayWorkspace, sanitizeNamespace } = await import('../src/workspace');

describe('makeReplayWorkspace', () => {
  it('constructs a Workspace with the given sql backend + namespace', async () => {
    const sql = { fake: 'sql' };
    await makeReplayWorkspace({ sql: sql as never, namespace: 'replay-run1-item1', seed: { files: {}, totalBytes: 0 } });
    expect(lastConstructedWith).toEqual({ sql, namespace: 'replay-run1-item1' });
  });

  it('writes text seed files via writeFile', async () => {
    writeFile.mockClear();
    await makeReplayWorkspace({
      sql: {} as never,
      namespace: 'ns',
      seed: { files: { '/notes.md': { text: 'hello' } }, totalBytes: 5 },
    });
    expect(writeFile).toHaveBeenCalledWith('/notes.md', 'hello');
  });

  it('absolutizes seed paths that are missing a leading slash', async () => {
    writeFile.mockClear();
    await makeReplayWorkspace({
      sql: {} as never,
      namespace: 'ns',
      seed: { files: { 'notes/a.md': { text: 'hi' } }, totalBytes: 2 },
    });
    expect(writeFile).toHaveBeenCalledWith('/notes/a.md', 'hi');
  });

  it('writes base64 seed files via writeFileBytes, decoded', async () => {
    writeFileBytes.mockClear();
    const base64 = btoa('binary content');
    await makeReplayWorkspace({
      sql: {} as never,
      namespace: 'ns',
      seed: { files: { '/blob.bin': { base64 } }, totalBytes: base64.length },
    });
    expect(writeFileBytes).toHaveBeenCalledTimes(1);
    const [path, bytes] = writeFileBytes.mock.calls[0]!;
    expect(path).toBe('/blob.bin');
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe('binary content');
  });

  it('teardown() rm -rf\'s the workspace root', async () => {
    rm.mockClear();
    const { teardown } = await makeReplayWorkspace({ sql: {} as never, namespace: 'ns', seed: { files: {}, totalBytes: 0 } });
    await teardown();
    expect(rm).toHaveBeenCalledWith('/', { recursive: true, force: true });
  });
});

describe('sanitizeNamespace', () => {
  it('replaces hyphens (e.g. from uuids) with underscores', () => {
    expect(sanitizeNamespace(['a1b2c3d4-e5f6-7890-abcd-ef1234567890', 'item-uuid-here']))
      .toBe('replay_a1b2c3d4_e5f6_7890_abcd_ef1234567890_item_uuid_here');
  });

  it('starts with a letter — guards a leading digit by prefixing replay_', () => {
    const ns = sanitizeNamespace(['123abc']);
    expect(ns).toBe('replay_123abc');
    expect(/^[A-Za-z]/.test(ns)).toBe(true);
  });

  it('replaces any other non alphanumeric/underscore character with underscore', () => {
    expect(sanitizeNamespace(['run.1', 'item id!'])).toBe('replay_run_1_item_id_');
  });

  it('joins multiple parts with underscores', () => {
    expect(sanitizeNamespace(['run1', 'item1'])).toBe('replay_run1_item1');
  });
});
