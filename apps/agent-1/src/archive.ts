// Conversation archive registration — the machinery lives in
// @ice-nine/feedback-runtime; this file just injects
// agent-1's own agent-versions.json plus a LAZY chat-workspace getter for
// workspace snapshotting. `getDefaultWorkspace()`
// resolves `getCloudflareContext()`, which is request-scoped ALS — safe to
// call from inside the observer callback, NOT
// safe to call eagerly at module scope (no request context exists yet when
// this file's top-level code runs on cold start). Passing a getter instead
// of the resolved workspace defers that call until `snapshotWorkspace`
// actually needs it, and any resolution failure is swallowed by that
// function's own try/catch (snapshotting is skipped for that turn only).
import { registerArchiveObserver } from '@ice-nine/feedback-runtime';
import { getDefaultWorkspace } from './connectors/cloudflare-shell';
import versions from './generated/agent-versions.json';

registerArchiveObserver({ versions, workspace: () => getDefaultWorkspace() });
