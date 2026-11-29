/**
 * agent-1's CF Access identity-binding gate helpers.
 *
 * agent-1 has NO public URL — it is reached only over web-app-1's `AGENT_1`
 * service binding, and web-app-1 forwards the caller's CF Access JWT (header
 * `cf-access-jwt-assertion` / `CF_Authorization` cookie). Historically the
 * agent gates trusted the front door blindly, which let any authenticated user
 * attach to any conversation DO (the instance id is client-controlled and
 * travels in the path). We now self-defend: every gate verifies the JWT
 * (mirroring `apps/api-app-1/src/middleware/auth.ts`) and binds the chat DO
 * instance id to the verified principal.
 *
 * `verifyAccess` itself is generic CF Access JWT verification — extracted
 * into `@ice-nine/feedback-runtime` since both the archive
 * observer's HTTP gate and the eval-run workflow's route gate need it, and
 * every agent app cloned from agent-1 needs it too. Re-exported here so this
 * stays the one import site for agent-1's own code. What stays local: deriving
 * agent-1's principal key from `sub` and binding a chat DO instance id to it
 * — genuinely app-specific.
 */
export {
  verifyAccess,
  extractToken,
  verifyInternalToken,
  INTERNAL_TOKEN_HEADER,
} from '@ice-nine/feedback-runtime';

/**
 * Derive a stable, URL-safe principal key from a verified CF Access `sub`.
 *
 * This is the SERVER-side twin of the derivation web-app-1's `/chat` loader
 * applies (`apps/web-app-1/app/routes/chat.tsx`) — both must agree so the chat
 * DO instance id (`<principalKey>__<slug>`) round-trips. Keep the two in sync.
 *
 * The chat DO instance id travels in the WebSocket path and must match
 * `[A-Za-z0-9_-]` (Flue percent-encodes anything else and its readiness check
 * then fails), so we sanitize to that alphabet.
 */
export function principalKeyFromSub(sub: string | undefined | null): string {
  const raw = (sub ?? '').trim();
  if (raw === '') return 'anonymous';
  return raw.replace(/[^a-z0-9]/gi, '_');
}

/**
 * True when a chat DO instance id belongs to `principalKey`. The id format is
 * `<principalKey>__<slug>`; we require the principal component (everything
 * before the FIRST `__`) to equal the caller's derived key. A missing
 * separator (no slug) is rejected — those ids were never issued by our loader.
 */
export function instanceIdMatchesPrincipal(
  instanceId: string,
  principalKey: string,
): boolean {
  const sep = instanceId.indexOf('__');
  if (sep <= 0) return false;
  return instanceId.slice(0, sep) === principalKey;
}
