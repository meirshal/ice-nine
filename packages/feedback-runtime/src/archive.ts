/**
 * Conversation archive — the feedback loop's capture layer.
 *
 * A second `observe()` subscriber (sibling of an app's own `registerGenAiObserver()`,
 * same event stream / registration idiom): buffers `turn_request` and pairs
 * it with `turn_end` into ONE Postgres row per turn, written fire-and-forget
 * via the HYPERDRIVE binding. Full payloads, OTel GenAI message shape — this
 * is the replayable substance the eval runner feeds on; GenAI spans carry the
 * projections.
 *
 * Extracted from `apps/agent-1/src/archive.ts` into this shared package
 * so agent apps cloned from agent-1 don't have to duplicate
 * the machinery — only the per-app `agentVersions` map is injected via
 * `config.versions`.
 *
 * Invariants:
 *  - never blocks or fails a turn: writes are fire-and-forget, errors logged;
 *  - no-op unless env.ARCHIVE_ENABLED === 'true' and HYPERDRIVE is bound;
 *  - skips compaction turns and anything inside an `eval-run` workflow run
 *    (the replay harness would otherwise archive its own replays).
 */
import { observe } from '@flue/runtime';
import { createPrismaClient, type DbEnv, type PrismaClient } from '@ice-nine/database';
import {
  pairTurnEvents,
  FILE_CAP_BYTES,
  EPISODE_CAP_BYTES,
  type TurnRequestLike,
  type WorkspaceSeed,
} from '@ice-nine/feedback';
import { getInvocation } from '@ice-nine/otel';

const MAX_PENDING = 50;
const MAX_TRACKED = 200;
const SKIP_WORKFLOWS = new Set(['eval-run']);

/**
 * Structurally-typed view of a Flue event, loose enough to accept both the
 * strict `FlueEvent` union from `@flue/runtime` (at the real `observe()`
 * call site) and plain literal fixtures in tests, without per-call-site
 * casting. Only the fields this module reads are named.
 */
export type FlueEventLike = { type: string; runId?: string; instanceId?: string; [key: string]: unknown };

/** Env subset `registerArchiveObserver` needs — any app's real `Env` satisfies this structurally. */
export interface ArchiveEnv extends DbEnv {
  ARCHIVE_ENABLED?: string;
}

export interface ArchiveState {
  pending: Map<string, TurnRequestLike & { instanceId?: string; runId?: string }>;
  skippedRuns: Set<string>;
  turnIndex: Map<string, number>;
  /** runId -> run_start.payload for NON-skipped workflow runs, capped like the other tracking maps. */
  runPayloads: Map<string, unknown>;
  /** runId -> workflowName from run_start — turn events inside a workflow run
   * carry only `runId`, not `workflowName`, so the name must be remembered
   * here (live-caught: sessions were archived as agentName 'workflow'). */
  runWorkflowNames: Map<string, string>;
  /** sessionId -> content hash of the last-written WorkspaceSnapshot, capped like the other tracking maps. */
  lastSnapshotHash: Map<string, string>;
}

export function createArchiveState(): ArchiveState {
  return {
    pending: new Map(),
    skippedRuns: new Set(),
    turnIndex: new Map(),
    runPayloads: new Map(),
    runWorkflowNames: new Map(),
    lastSnapshotHash: new Map(),
  };
}

/** Evicts the oldest entry once `map` reaches `MAX_TRACKED`, mirroring the other capped maps below. */
function capMap<K, V>(map: Map<K, V>): void {
  if (map.size < MAX_TRACKED) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

export interface ArchiveWrite {
  session: {
    id: string;
    agentName: string;
    kind: 'chat' | 'workflow';
    versionHash: string;
    gitSha: string;
    model: string;
    /** Workflow trigger payload (run_start.payload) — only set for `kind: 'workflow'` sessions. */
    payload?: unknown;
  };
  trace: {
    sessionId: string;
    turnId: string;
    /** In-memory turn index per session, resets on isolate eviction. Best-effort within one isolate lifetime — consumers must order turns by createdAt, not index. */
    index: number;
    systemInstructions: unknown;
    inputMessages: unknown;
    outputMessages: unknown;
    model: string;
    /** From the assistant envelope's usage block when present. */
    tokensIn?: number | null;
    tokensOut?: number | null;
    /** Join key to the active OTel span when one is in ALS (HTTP path).
     * Null on the DO/WebSocket path where GenAI spans are standalone. */
    otelTraceId?: string | null;
  };
}

/** Best-effort join to the in-flight OTel root (HTTP path only). DO/WS
 * turns have no ALS invocation — leave null rather than inventing an id
 * that wouldn't match any Coralogix span. */
function currentOtelTraceId(): string | null {
  try {
    const inv = getInvocation();
    const ctx = inv?.currentSpan?.toData().context;
    return ctx?.traceId ?? null;
  } catch {
    return null;
  }
}

/** Workflow runIds/sessionIds follow `workflow:<name>:<ulid>` — last-resort
 * name recovery when the run_start that named the run was never observed
 * (isolate restart mid-run evicted `runWorkflowNames`). */
function workflowNameFromRunId(runId: string): string | undefined {
  const match = /^workflow:([^:]+):/.exec(runId);
  return match?.[1];
}

/** Chat instance ids look like `<principal>__<slug>` for agent `chat`.
 * Workflow TURN events carry only `runId` (Flue puts `workflowName` on
 * `run_start`, not on turn events — live-caught: relying on
 * `e.workflowName` archived every workflow session as agentName
 * 'workflow'), so the name comes from the run_start-populated
 * `runWorkflowNames` map, falling back to parsing the runId format. */
function agentNameFor(
  e: { runId?: string; workflowName?: string },
  runWorkflowNames: Map<string, string>,
): { name: string; kind: 'chat' | 'workflow' } {
  if (e.runId || e.workflowName) {
    const name =
      (typeof e.workflowName === 'string' ? e.workflowName : undefined) ??
      (e.runId ? runWorkflowNames.get(e.runId) : undefined) ??
      (e.runId ? workflowNameFromRunId(e.runId) : undefined) ??
      'workflow';
    return { name, kind: 'workflow' };
  }
  return { name: 'chat', kind: 'chat' };
}

export function archiveReducer(
  state: ArchiveState,
  rawEvent: FlueEventLike,
  agentVersions: Record<string, string> = {},
): ArchiveWrite | null {
  // Flue's event union is a large discriminated type; the fields this
  // reducer reads vary per branch below, so work loosely (`any`) internally
  // once past the public, structurally-typed `FlueEventLike` signature.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see comment above
  const event = rawEvent as any;
  if (event.type === 'run_start' || event.type === 'run_resume') {
    if (SKIP_WORKFLOWS.has(event.workflowName)) {
      if (state.skippedRuns.size >= MAX_TRACKED) {
        const oldest = state.skippedRuns.values().next().value;
        if (oldest !== undefined) state.skippedRuns.delete(oldest);
      }
      state.skippedRuns.add(event.runId);
    } else {
      if (event.runId && typeof event.workflowName === 'string') {
        capMap(state.runWorkflowNames);
        state.runWorkflowNames.set(event.runId, event.workflowName);
      }
      if (event.runId && event.payload !== undefined) {
        capMap(state.runPayloads);
        state.runPayloads.set(event.runId, event.payload);
      }
    }
    return null;
  }
  if (event.runId && state.skippedRuns.has(event.runId)) return null;
  // Self-exclusion must survive a mid-run isolate restart (fresh-review
  // round 2): `skippedRuns` is in-memory — if the eval-run DO restarts,
  // no run_start is observed in the new isolate and its replay/judge turns
  // would be archived (feedback-on-feedback). The runId format
  // `workflow:<name>:<ulid>` carries the name, so check it directly too.
  if (event.runId) {
    const parsedName = workflowNameFromRunId(event.runId);
    if (parsedName && SKIP_WORKFLOWS.has(parsedName)) return null;
  }

  if (event.type === 'turn_request') {
    if (event.purpose !== 'agent') return null;
    if (state.pending.size >= MAX_PENDING) {
      const oldest = state.pending.keys().next().value;
      if (oldest !== undefined) state.pending.delete(oldest);
    }
    state.pending.set(event.turnId, event);
    return null;
  }

  if (event.type === 'turn_end') {
    const req = state.pending.get(event.turnId);
    state.pending.delete(event.turnId);
    if (!req || event.purpose !== 'agent') return null;

    const sessionId = req.runId ?? req.instanceId ?? 'unknown';
    const { name, kind } = agentNameFor(req, state.runWorkflowNames);
    const index = state.turnIndex.get(sessionId) ?? 0;
    if (state.turnIndex.size >= MAX_TRACKED) {
      const oldest = state.turnIndex.keys().next().value;
      if (oldest !== undefined) state.turnIndex.delete(oldest);
    }
    state.turnIndex.set(sessionId, index + 1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `event` is the loosely-typed reducer input above
    const turnPayload = pairTurnEvents(req, event as any);
    const sessionPayload = kind === 'workflow' ? state.runPayloads.get(sessionId) : undefined;

    return {
      session: {
        id: sessionId,
        agentName: name,
        kind,
        versionHash: agentVersions[name] ?? 'unversioned',
        gitSha: agentVersions._gitSha ?? 'unknown',
        model: turnPayload.model,
        ...(sessionPayload !== undefined ? { payload: sessionPayload } : {}),
      },
      trace: {
        sessionId,
        turnId: event.turnId as string,
        index,
        systemInstructions: turnPayload.systemInstructions,
        inputMessages: turnPayload.inputMessages,
        outputMessages: turnPayload.outputMessages,
        model: turnPayload.model,
        tokensIn: turnPayload.tokensIn ?? null,
        tokensOut: turnPayload.tokensOut ?? null,
        otelTraceId: currentOtelTraceId(),
      },
    };
  }

  return null;
}

let prisma: PrismaClient | undefined;

async function persist(env: ArchiveEnv, write: ArchiveWrite): Promise<void> {
  prisma ??= createPrismaClient(env);
  const now = new Date();
  const { payload, ...sessionRest } = write.session;
  await prisma.agentSession.upsert({
    where: { id: write.session.id },
    create: { ...sessionRest, payload: (payload ?? undefined) as never, startedAt: now, lastEventAt: now },
    update: { lastEventAt: now, versionHash: write.session.versionHash, gitSha: write.session.gitSha },
  });
  // update-if-null: only backfill payload when the session row doesn't already
  // carry one (the create branch above already set it for brand-new sessions).
  // Read-then-conditionally-update rather than a single filtered upsert to
  // sidestep JSON-column NULL-filter semantics differences across drivers.
  if (payload !== undefined) {
    const existing = await prisma.agentSession.findUnique({
      where: { id: write.session.id },
      select: { payload: true },
    });
    if (existing && existing.payload === null) {
      await prisma.agentSession.update({ where: { id: write.session.id }, data: { payload: payload as never } });
    }
  }
  await prisma.agentTrace.upsert({
    where: { sessionId_turnId: { sessionId: write.trace.sessionId, turnId: write.trace.turnId } },
    create: write.trace as never,
    update: {},
  });
}

// ---------------------------------------------------------------------------
// Workspace snapshotting — chat AND workflow sessions.
//
// After a successful trace persist, walk the DO's workspace, build a capped
// `WorkspaceSeed`-shaped snapshot, hash it, and upsert a `WorkspaceSnapshot`
// row ONLY when the hash differs from the last one recorded for that session
// (tracked in `state.lastSnapshotHash`, capped like the other tracking maps —
// an isolate restart just means one redundant-but-idempotent upsert). Never
// throws: caught inside `snapshotWorkspace` itself, same invariant as trace
// writes.
//
// Chat promote uses T-1 (latest snapshot strictly before the trigger group).
// Workflow promote uses the earliest snapshot for the session as a
// best-effort starting seed (post-first-turn for single-shot read-only
// workflows ≈ hydrated start state; writers may include mid-loop edits).
// ---------------------------------------------------------------------------

/** Structural mirror of the surface `@cloudflare/shell`'s `Workspace` exposes
 * (`glob`, `readFile`, optional `stat`) — declared here (not imported) so this package stays
 * free of a hard `@cloudflare/shell` dependency; any object satisfying this
 * shape (including a real `Workspace` instance) works. */
export interface WorkspaceGlobEntry {
  path: string;
  type: string;
}
export interface WorkspaceLike {
  glob(pattern: string): Promise<WorkspaceGlobEntry[]>;
  readFile(path: string): Promise<string | null>;
  /** Optional: if provided, used to pre-check file sizes before reading. */
  stat?(path: string): Promise<{ size: number } | null>;
}

/** A `WorkspaceLike`, or a (possibly async) getter for one — the lazy form
 * lets callers (agent-1's `src/archive.ts`) defer resolution (e.g. through
 * `getCloudflareContext()`) until inside the observer callback, where
 * request-scoped ALS is actually populated, instead of at module scope. */
export type WorkspaceProvider = WorkspaceLike | (() => WorkspaceLike | Promise<WorkspaceLike>);

export interface WorkspaceFileInput {
  path: string;
  text: string;
}

/** Pure: applies FILE_CAP_BYTES / EPISODE_CAP_BYTES (reused from
 * `@ice-nine/feedback`'s `WorkspaceSeed` caps) to an already-read file
 * list. An oversized file is dropped (`truncated: true`); once the running
 * total would exceed the episode budget, accumulation stops entirely
 * (`truncated: true`) rather than skipping just that file. */
export function buildWorkspaceSnapshot(
  files: WorkspaceFileInput[],
  caps: { fileCapBytes: number; episodeCapBytes: number } = {
    fileCapBytes: FILE_CAP_BYTES,
    episodeCapBytes: EPISODE_CAP_BYTES,
  },
): { files: WorkspaceSeed['files']; totalBytes: number; truncated: boolean } {
  const encoder = new TextEncoder();
  const out: WorkspaceSeed['files'] = {};
  let totalBytes = 0;
  let truncated = false;
  for (const file of files) {
    const byteLength = encoder.encode(file.text).length;
    if (byteLength > caps.fileCapBytes) {
      truncated = true;
      continue;
    }
    if (totalBytes + byteLength > caps.episodeCapBytes) {
      truncated = true;
      break;
    }
    out[file.path] = { text: file.text };
    totalBytes += byteLength;
  }
  return { files: out, totalBytes, truncated };
}

/** Trivial — kept as a named export so the gating logic reads declaratively
 * at call sites and is independently testable. */
export function snapshotChanged(prevHash: string | undefined, nextHash: string): boolean {
  return prevHash !== nextHash;
}

export type HashFn = (input: string) => Promise<string>;

/** Canonical form hashed for change-detection: sorted-by-path
 * `path length content` records joined by ``, so any file
 * add/remove/edit changes the hash deterministically regardless of object
 * key iteration order. */
function canonicalizeFiles(files: WorkspaceSeed['files']): string {
  return Object.keys(files)
    .sort()
    .map((path) => {
      const file = files[path]!;
      const content = 'text' in file ? file.text : file.base64;
      return `${path} ${content.length} ${content}`;
    })
    .join('');
}

/** WebCrypto SHA-256, hex-encoded — available in both Workers and modern
 * Node (vitest). The default `HashFn`; tests inject a cheaper stub via
 * `snapshotWorkspace`'s `deps.hashFn`. */
export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computeContentHash(
  files: WorkspaceSeed['files'],
  hashFn: HashFn = sha256Hex,
): Promise<string> {
  return hashFn(canonicalizeFiles(files));
}

interface ReadWorkspaceFilesResult {
  files: WorkspaceFileInput[];
  truncated: boolean;
}

async function readWorkspaceFiles(
  workspace: WorkspaceLike,
  caps: { fileCapBytes: number; episodeCapBytes: number } = {
    fileCapBytes: FILE_CAP_BYTES,
    episodeCapBytes: EPISODE_CAP_BYTES,
  },
): Promise<ReadWorkspaceFilesResult> {
  const entries = await workspace.glob('**');
  const files: WorkspaceFileInput[] = [];
  const encoder = new TextEncoder();
  let totalBytes = 0;
  let truncated = false;

  for (const entry of entries) {
    if (entry.type !== 'file') continue;

    // If stat is available, use it to pre-check sizes
    if (workspace.stat) {
      const stat = await workspace.stat(entry.path);
      if (stat && stat.size > caps.fileCapBytes) {
        // File is oversized, skip it without reading
        truncated = true;
        continue;
      }
      if (stat && totalBytes + stat.size > caps.episodeCapBytes) {
        // Adding this file would exceed episode budget, stop walking
        truncated = true;
        break;
      }
    }

    const content = await workspace.readFile(entry.path);
    if (typeof content !== 'string') continue;

    const byteLength = encoder.encode(content).length;

    // If no stat available, check sizes after reading
    if (!workspace.stat) {
      if (byteLength > caps.fileCapBytes) {
        // File is oversized, skip it
        truncated = true;
        continue;
      }
      if (totalBytes + byteLength > caps.episodeCapBytes) {
        // Adding this file would exceed episode budget, stop walking
        truncated = true;
        break;
      }
    }

    files.push({ path: entry.path, text: content });
    totalBytes += byteLength;
  }

  return { files, truncated };
}

export interface WorkspaceSnapshotRow {
  sessionId: string;
  turnId: string;
  files: WorkspaceSeed['files'];
  totalBytes: number;
  contentHash: string;
  truncated: boolean;
}

export interface SnapshotWorkspaceDeps {
  upsert(row: WorkspaceSnapshotRow): Promise<void>;
  /** Injectable for tests — defaults to `sha256Hex`. */
  hashFn?: HashFn;
  /** Injectable for tests — defaults to FILE_CAP_BYTES and EPISODE_CAP_BYTES. */
  caps?: { fileCapBytes: number; episodeCapBytes: number };
}

/**
 * Hash-gated workspace snapshot for chat and workflow sessions. Resolves
 * `provider` (lazily, if it's a function), walks the workspace, builds a
 * capped snapshot, and calls `deps.upsert` only when the content hash
 * differs from `state.lastSnapshotHash`'s last-recorded value for this
 * session. Never throws — every failure (workspace resolution, read,
 * upsert) is caught and logged, matching the trace-write invariant.
 */
export async function snapshotWorkspace(
  write: ArchiveWrite,
  provider: WorkspaceProvider,
  state: ArchiveState,
  deps: SnapshotWorkspaceDeps,
): Promise<void> {
  try {
    const workspace = typeof provider === 'function' ? await provider() : provider;
    if (!workspace) return;
    const caps = deps.caps ?? { fileCapBytes: FILE_CAP_BYTES, episodeCapBytes: EPISODE_CAP_BYTES };
    const { files: fileInputs, truncated: readTruncated } = await readWorkspaceFiles(workspace, caps);
    const snapshot = buildWorkspaceSnapshot(fileInputs, caps);
    // Merge truncated flags: if either readWorkspaceFiles or buildWorkspaceSnapshot marked truncated, keep it true
    const truncated = readTruncated || snapshot.truncated;
    const hash = await computeContentHash(snapshot.files, deps.hashFn);
    const prevHash = state.lastSnapshotHash.get(write.session.id);
    if (!snapshotChanged(prevHash, hash)) return;
    await deps.upsert({
      sessionId: write.session.id,
      turnId: write.trace.turnId,
      files: snapshot.files,
      totalBytes: snapshot.totalBytes,
      contentHash: hash,
      truncated,
    });
    // Only record the hash once the upsert has actually succeeded — if it
    // throws, we want the NEXT snapshot attempt for this session to retry
    // against the same prevHash rather than silently skip this content
    // state forever (a failed upsert must not look like a no-op change).
    capMap(state.lastSnapshotHash);
    state.lastSnapshotHash.set(write.session.id, hash);
  } catch (err) {
    console.error('[archive] workspace snapshot failed', { sessionId: write.session.id, err: String(err) });
  }
}

let registered = false;

/**
 * Register the archive observer once at module scope. `config.versions` is
 * the app's `agent-versions.json` (name → content hash, plus `_gitSha`) —
 * the ONLY thing that varies per app besides `config.workspace`.
 * `config.workspace` is optional (workflow sessions / tests never snapshot);
 * it may be a `WorkspaceLike` or a lazy getter (see `WorkspaceProvider`).
 */
export function registerArchiveObserver<TEnv extends ArchiveEnv = ArchiveEnv>(
  config: {
    versions: Record<string, string>;
    workspace?: WorkspaceProvider;
    /** Lifetime anchor for the fire-and-forget persist chain. In a plain
     * Worker `fetch` handler the isolate may be torn down as soon as the
     * response returns, so consumers there MUST pass `ctx.waitUntil` or the
     * turn that just ended can be dropped mid-INSERT. Inside Durable Objects
     * (agent-1's Chat/workflow DOs — where every Flue event fires) the
     * runtime keeps the object alive while I/O is pending and
     * `state.waitUntil` is a documented no-op, so omitting this is safe
     * there. Optional for that reason, not because durability is optional. */
    waitUntil?: (promise: Promise<unknown>) => void;
  },
): void {
  if (registered) return;
  registered = true;
  const state = createArchiveState();
  observe((event, ctx) => {
    try {
      const env = (ctx as unknown as { env?: TEnv }).env;
      if (!env || env.ARCHIVE_ENABLED !== 'true' || !env.HYPERDRIVE) return;
      const write = archiveReducer(state, event as never, config.versions);
      if (!write) return;

      const attemptPersist = () => persist(env, write);
      // Fire-and-forget with one retry; archive must never break the agent.
      // Workspace snapshotting only runs after a SUCCESSFUL trace persist
      // (per `persisted` below), and is itself fully self-contained
      // (never throws — see `snapshotWorkspace`).
      let persisted = false;
      const chain = attemptPersist()
        .then(() => {
          persisted = true;
        })
        .catch(() =>
          attemptPersist()
            .then(() => {
              persisted = true;
            })
            .catch((err) =>
              console.error('[archive] write failed', { sessionId: write.session.id, err: String(err) }),
            ),
        )
        .then(() => {
          if (!persisted || !config.workspace) return;
          return snapshotWorkspace(write, config.workspace, state, {
            upsert: async (row) => {
              prisma ??= createPrismaClient(env);
              await prisma.workspaceSnapshot.upsert({
                where: { sessionId_turnId: { sessionId: row.sessionId, turnId: row.turnId } },
                create: {
                  sessionId: row.sessionId,
                  turnId: row.turnId,
                  files: row.files as never,
                  totalBytes: row.totalBytes,
                  contentHash: row.contentHash,
                  truncated: row.truncated,
                },
                update: {},
              });
            },
          });
        });
      // Anchor the chain to the invocation lifetime where a waitUntil is
      // available; otherwise rely on DO pending-I/O semantics (see the
      // config.waitUntil docblock).
      if (config.waitUntil) {
        config.waitUntil(chain);
      } else {
        void chain;
      }
    } catch (err) {
      console.error('[archive] observer error', String(err));
    }
  });
}
