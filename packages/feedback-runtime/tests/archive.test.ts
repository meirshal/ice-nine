import { describe, expect, it, vi } from 'vitest';
import {
  archiveReducer,
  createArchiveState,
  buildWorkspaceSnapshot,
  snapshotChanged,
  snapshotWorkspace,
  type WorkspaceLike,
  type ArchiveWrite,
} from '../src/archive';

const reqEvent = {
  type: 'turn_request', turnId: 't1', purpose: 'agent', instanceId: 'u1__chat-abc',
  model: 'anthropic/claude-sonnet-4-5', provider: 'anthropic', api: 'messages',
  input: { systemPrompt: 'sys', messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }] },
};
const endEvent = {
  type: 'turn_end', turnId: 't1', purpose: 'agent', instanceId: 'u1__chat-abc',
  message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] }, toolResults: [],
};

describe('archiveReducer', () => {
  it('buffers turn_request and emits a write on turn_end', () => {
    const state = createArchiveState();
    expect(archiveReducer(state, reqEvent)).toBeNull();
    const write = archiveReducer(state, endEvent);
    expect(write).not.toBeNull();
    expect(write!.session.id).toBe('u1__chat-abc');
    expect(write!.session.agentName).toBe('chat');
    expect(write!.trace.turnId).toBe('t1');
    expect(write!.trace.inputMessages).toEqual(reqEvent.input.messages);
    // No usage on fixture message → null columns (not silently dropped)
    expect(write!.trace.tokensIn).toBeNull();
    expect(write!.trace.tokensOut).toBeNull();
  });

  it('records tokensIn/tokensOut from the assistant envelope usage block', () => {
    const state = createArchiveState();
    archiveReducer(state, reqEvent);
    const write = archiveReducer(state, {
      ...endEvent,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'a' }],
        usage: { input: 50, output: 12, cacheRead: 0, cacheWrite: 0 },
      },
    });
    expect(write!.trace.tokensIn).toBe(50);
    expect(write!.trace.tokensOut).toBe(12);
  });

  it('ignores compaction turns', () => {
    const state = createArchiveState();
    archiveReducer(state, { ...reqEvent, purpose: 'compaction' });
    expect(archiveReducer(state, { ...endEvent, purpose: 'compaction' })).toBeNull();
  });

  it('skips events for eval-run workflow runs (no feedback-on-feedback)', () => {
    const state = createArchiveState();
    archiveReducer(state, {
      type: 'run_start', runId: 'r9', workflowName: 'eval-run', instanceId: 'wf-1',
      owner: { kind: 'workflow', workflowName: 'eval-run', instanceId: 'wf-1' }, startedAt: '', payload: {},
    });
    archiveReducer(state, { ...reqEvent, runId: 'r9' });
    expect(archiveReducer(state, { ...endEvent, runId: 'r9' })).toBeNull();
  });

  it('caps the pending buffer', () => {
    const state = createArchiveState();
    for (let i = 0; i < 200; i++) archiveReducer(state, { ...reqEvent, turnId: `t${i}` });
    expect(state.pending.size).toBeLessThanOrEqual(50);
  });

  it('caps skippedRuns and turnIndex tracking maps at 200 entries', () => {
    const state = createArchiveState();
    // Feed 300 distinct run_start events for eval-run workflow
    for (let i = 0; i < 300; i++) {
      archiveReducer(state, {
        type: 'run_start',
        runId: `eval-run-${i}`,
        workflowName: 'eval-run',
        instanceId: `wf-${i}`,
        owner: { kind: 'workflow', workflowName: 'eval-run', instanceId: `wf-${i}` },
        startedAt: '',
        payload: {},
      });
    }
    // Feed 300 turn_end-completed turns across distinct sessions
    for (let i = 0; i < 300; i++) {
      archiveReducer(state, { ...reqEvent, turnId: `t${i}`, instanceId: `session-${i}` });
      archiveReducer(state, { ...endEvent, turnId: `t${i}`, instanceId: `session-${i}` });
    }
    expect(state.skippedRuns.size).toBeLessThanOrEqual(200);
    expect(state.turnIndex.size).toBeLessThanOrEqual(200);
  });

  it('captures run_start.payload onto the workflow session write', () => {
    const state = createArchiveState();
    archiveReducer(state, {
      type: 'run_start', runId: 'wf-run-1', workflowName: 'periodic-summary', instanceId: 'wf-1',
      owner: { kind: 'workflow', workflowName: 'periodic-summary', instanceId: 'wf-1' },
      startedAt: '', payload: { trigger: 'cron', payload: { foo: 'bar' } },
    });
    // Real Flue turn events carry only runId — NO workflowName (that's a
    // run_start-only field). The fixture must mirror that or the agent-name
    // derivation bug (sessions archived as agentName 'workflow') hides.
    const write = archiveReducer(state, {
      ...reqEvent, runId: 'wf-run-1', turnId: 'wt1',
    });
    // turn_request never emits a write
    expect(write).toBeNull();
    const endWrite = archiveReducer(state, { ...endEvent, runId: 'wf-run-1', turnId: 'wt1' });
    expect(endWrite).not.toBeNull();
    expect(endWrite!.session.kind).toBe('workflow');
    expect(endWrite!.session.agentName).toBe('periodic-summary');
    expect(endWrite!.session.payload).toEqual({ trigger: 'cron', payload: { foo: 'bar' } });
  });

  it('skips eval-run turns even when run_start was never observed (isolate restart)', () => {
    // Round-2 finding: skippedRuns is in-memory; after a mid-run DO restart
    // the run_start is gone, but the runId itself names the workflow —
    // eval-run turns must STILL be excluded (no feedback-on-feedback).
    const state = createArchiveState();
    const runId = 'workflow:eval-run:01KY55P2PVPMHDBNJKNNX5KVEB';
    archiveReducer(state, { ...reqEvent, runId, turnId: 'wt1' });
    expect(archiveReducer(state, { ...endEvent, runId, turnId: 'wt1' })).toBeNull();
  });

  it('recovers the workflow name from the runId format when run_start was never observed', () => {
    // Isolate restart mid-run: runWorkflowNames is empty, but the runId
    // itself is `workflow:<name>:<ulid>`.
    const state = createArchiveState();
    const runId = 'workflow:periodic-summary:01KY2EHVAJEH3C3JBGH0GSQRC8';
    archiveReducer(state, { ...reqEvent, runId, turnId: 'wt1' });
    const write = archiveReducer(state, { ...endEvent, runId, turnId: 'wt1' });
    expect(write!.session.agentName).toBe('periodic-summary');
    expect(write!.session.kind).toBe('workflow');
  });

  it('does not attach a payload to chat sessions', () => {
    const state = createArchiveState();
    archiveReducer(state, reqEvent);
    const write = archiveReducer(state, endEvent);
    expect(write!.session.kind).toBe('chat');
    expect(write!.session.payload).toBeUndefined();
  });

  it('caps the runPayloads tracking map at 200 entries', () => {
    const state = createArchiveState();
    for (let i = 0; i < 300; i++) {
      archiveReducer(state, {
        type: 'run_start', runId: `run-${i}`, workflowName: 'periodic-summary', instanceId: `wf-${i}`,
        owner: { kind: 'workflow', workflowName: 'periodic-summary', instanceId: `wf-${i}` },
        startedAt: '', payload: { i },
      });
    }
    expect(state.runPayloads.size).toBeLessThanOrEqual(200);
  });
});

describe('buildWorkspaceSnapshot', () => {
  it('includes small files and reports totalBytes', () => {
    const result = buildWorkspaceSnapshot(
      [{ path: '/a.md', text: 'hello' }, { path: '/b.md', text: 'world!' }],
      { fileCapBytes: 1000, episodeCapBytes: 10000 },
    );
    expect(result.truncated).toBe(false);
    expect(result.files).toEqual({ '/a.md': { text: 'hello' }, '/b.md': { text: 'world!' } });
    expect(result.totalBytes).toBe(11);
  });

  it('drops an oversized file and marks truncated', () => {
    const result = buildWorkspaceSnapshot(
      [{ path: '/small.md', text: 'ok' }, { path: '/huge.md', text: 'x'.repeat(100) }],
      { fileCapBytes: 10, episodeCapBytes: 10000 },
    );
    expect(result.truncated).toBe(true);
    expect(result.files).toEqual({ '/small.md': { text: 'ok' } });
  });

  it('stops accumulating once the episode budget is exceeded and marks truncated', () => {
    const result = buildWorkspaceSnapshot(
      [{ path: '/a.md', text: 'x'.repeat(8) }, { path: '/b.md', text: 'y'.repeat(8) }],
      { fileCapBytes: 100, episodeCapBytes: 10 },
    );
    expect(result.truncated).toBe(true);
    expect(result.files).toEqual({ '/a.md': { text: 'xxxxxxxx' } });
  });
});

describe('snapshotChanged', () => {
  it('is true when hashes differ, false when equal', () => {
    expect(snapshotChanged(undefined, 'h1')).toBe(true);
    expect(snapshotChanged('h1', 'h1')).toBe(false);
    expect(snapshotChanged('h1', 'h2')).toBe(true);
  });
});

describe('snapshotWorkspace', () => {
  function makeWrite(kind: 'chat' | 'workflow', overrides: Partial<ArchiveWrite> = {}): ArchiveWrite {
    return {
      session: { id: 's1', agentName: 'chat', kind, versionHash: 'v1', gitSha: 'g1', model: 'm1' },
      trace: {
        sessionId: 's1', turnId: 't1', index: 0, systemInstructions: null,
        inputMessages: [], outputMessages: [], model: 'm1',
      },
      ...overrides,
    };
  }

  function fakeWorkspace(files: Record<string, string>): WorkspaceLike {
    return {
      async glob() {
        return Object.keys(files).map((path) => ({ path, type: 'file' as const }));
      },
      async readFile(path: string) {
        return files[path] ?? null;
      },
    };
  }

  const hashFn = async (input: string) => `hash:${input.length}`;

  it('snapshots workflow sessions (needed for promote workspaceSeed)', async () => {
    const state = createArchiveState();
    const upsert = vi.fn().mockResolvedValue(undefined);
    await snapshotWorkspace(makeWrite('workflow'), fakeWorkspace({ '/a.md': 'x' }), state, { upsert, hashFn });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0]![0].files).toEqual({ '/a.md': { text: 'x' } });
  });

  it('upserts on first snapshot, then skips when the hash is unchanged', async () => {
    const state = createArchiveState();
    const upsert = vi.fn().mockResolvedValue(undefined);
    const workspace = fakeWorkspace({ '/notes/a.md': 'hello', '/huge.bin': 'z'.repeat(1_000_000) });

    await snapshotWorkspace(makeWrite('chat'), workspace, state, { upsert, hashFn });
    expect(upsert).toHaveBeenCalledTimes(1);
    const [row] = upsert.mock.calls[0]!;
    expect(row.sessionId).toBe('s1');
    expect(row.turnId).toBe('t1');
    expect(row.truncated).toBe(true); // huge.bin dropped by FILE_CAP_BYTES
    expect(row.files).toEqual({ '/notes/a.md': { text: 'hello' } });

    // Same content on a later turn -> hash unchanged -> no second write.
    await snapshotWorkspace(makeWrite('chat', { trace: { ...makeWrite('chat').trace, turnId: 't2' } }), workspace, state, { upsert, hashFn });
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('does not record the content hash when the upsert fails, so the next attempt retries', async () => {
    const state = createArchiveState();
    const upsert = vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(undefined);
    const workspace = fakeWorkspace({ '/notes/a.md': 'hello' });

    // First attempt: upsert throws -> snapshotWorkspace swallows it (never throws) but
    // must NOT have recorded lastSnapshotHash for this session/content.
    await snapshotWorkspace(makeWrite('chat'), workspace, state, { upsert, hashFn });
    expect(state.lastSnapshotHash.get('s1')).toBeUndefined();

    // Second attempt with the SAME unchanged content must retry the upsert
    // (not be skipped as "hash unchanged"), since the first write never landed.
    await snapshotWorkspace(makeWrite('chat', { trace: { ...makeWrite('chat').trace, turnId: 't2' } }), workspace, state, { upsert, hashFn });
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(state.lastSnapshotHash.get('s1')).toBeDefined();
  });

  it('resolves a lazy workspace provider function', async () => {
    const state = createArchiveState();
    const upsert = vi.fn().mockResolvedValue(undefined);
    const provider = () => fakeWorkspace({ '/a.md': 'x' });
    await snapshotWorkspace(makeWrite('chat'), provider, state, { upsert, hashFn });
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('never throws when the workspace resolution fails', async () => {
    const state = createArchiveState();
    const upsert = vi.fn();
    const provider = () => {
      throw new Error('boom');
    };
    await expect(
      snapshotWorkspace(makeWrite('chat'), provider, state, { upsert, hashFn }),
    ).resolves.toBeUndefined();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('skips oversized files without reading when stat is available', async () => {
    const state = createArchiveState();
    const upsert = vi.fn().mockResolvedValue(undefined);
    const readFileSpy = vi.fn();

    const workspace: WorkspaceLike = {
      async glob() {
        return [
          { path: '/small.md', type: 'file' as const },
          { path: '/huge.md', type: 'file' as const },
        ];
      },
      async readFile(path: string) {
        readFileSpy(path);
        if (path === '/small.md') return 'hello';
        if (path === '/huge.md') return 'x'.repeat(10_000_000);
        return null;
      },
      async stat(path: string) {
        if (path === '/small.md') return { size: 5 };
        if (path === '/huge.md') return { size: 10_000_000 };
        return null;
      },
    };

    await snapshotWorkspace(makeWrite('chat'), workspace, state, { upsert, hashFn });
    expect(upsert).toHaveBeenCalledTimes(1);
    const [row] = upsert.mock.calls[0]!;
    // huge.md should be skipped without being read
    expect(row.truncated).toBe(true);
    expect(row.files).toEqual({ '/small.md': { text: 'hello' } });
    // Verify readFile was never called for huge.md
    expect(readFileSpy).toHaveBeenCalledWith('/small.md');
    expect(readFileSpy).not.toHaveBeenCalledWith('/huge.md');
  });

  it('stops walking early when stat totals exceed episode cap', async () => {
    const state = createArchiveState();
    const upsert = vi.fn().mockResolvedValue(undefined);
    const readFileSpy = vi.fn();

    const workspace: WorkspaceLike = {
      async glob() {
        return [
          { path: '/a.md', type: 'file' as const },
          { path: '/b.md', type: 'file' as const },
          { path: '/c.md', type: 'file' as const },
        ];
      },
      async readFile(path: string) {
        readFileSpy(path);
        if (path === '/a.md') return 'x'.repeat(6);
        if (path === '/b.md') return 'y'.repeat(6);
        if (path === '/c.md') return 'z'.repeat(6);
        return null;
      },
      async stat(path: string) {
        if (path === '/a.md') return { size: 6 };
        if (path === '/b.md') return { size: 6 };
        if (path === '/c.md') return { size: 6 };
        return null;
      },
    };

    // Episode cap is 10 bytes, so after /a.md (6) + /b.md (6), we exceed budget
    const customCaps = { fileCapBytes: 100, episodeCapBytes: 10 };

    await snapshotWorkspace(makeWrite('chat'), workspace, state, { upsert, hashFn, caps: customCaps });
    expect(upsert).toHaveBeenCalledTimes(1);
    const [row] = upsert.mock.calls[0]!;

    // The walk should stop after accumulating files that exceed the episode cap
    expect(row.truncated).toBe(true);
    // c.md should not be read because the total already exceeds episode cap
    expect(readFileSpy).not.toHaveBeenCalledWith('/c.md');
  });

  it('falls back to read-based cap when stat is unavailable', async () => {
    const state = createArchiveState();
    const upsert = vi.fn().mockResolvedValue(undefined);
    const readFileSpy = vi.fn();

    // Workspace without stat method
    const workspace: WorkspaceLike = {
      async glob() {
        return [
          { path: '/a.md', type: 'file' as const },
          { path: '/b.md', type: 'file' as const },
          { path: '/c.md', type: 'file' as const },
        ];
      },
      async readFile(path: string) {
        readFileSpy(path);
        if (path === '/a.md') return 'x'.repeat(6);
        if (path === '/b.md') return 'y'.repeat(6);
        if (path === '/c.md') return 'z'.repeat(6);
        return null;
      },
    };

    // Use small episode cap so we exceed after reading a couple files
    const customCaps = { fileCapBytes: 100, episodeCapBytes: 10 };

    await snapshotWorkspace(makeWrite('chat'), workspace, state, { upsert, hashFn, caps: customCaps });
    expect(upsert).toHaveBeenCalledTimes(1);
    const [row] = upsert.mock.calls[0]!;

    // Without stat, we should still respect the episode cap by stopping
    // after we've read enough bytes
    expect(row.truncated).toBe(true);
    // c.md should not be read because accumulated bytes already exceed cap
    expect(readFileSpy).not.toHaveBeenCalledWith('/c.md');
  });
});
