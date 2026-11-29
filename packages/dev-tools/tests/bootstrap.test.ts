/**
 * Unit tests for `bootstrap`.
 *
 * Covers:
 *   - buildBranchProtectionPayload() returns the expected required checks
 *     (including `spawn-preview`), strict:true, enforce_admins:true.
 *   - decideRemoteAction() remote-wiring decisions.
 */
import { describe, it, expect } from 'vitest';
import { buildBranchProtectionPayload, decideRemoteAction } from '../src/commands/bootstrap.js';

describe('buildBranchProtectionPayload', () => {
  it('requires the expected status checks including spawn-preview', () => {
    const payload = buildBranchProtectionPayload();
    expect(payload.required_status_checks.contexts).toEqual([
      'track-changes',
      'lint',
      'build-web-app-1',
      'build-api-app-1',
      'build-worker-app-1',
      'build-scheduler',
      'build-agent-1',
      'spawn-preview',
    ]);
    expect(payload.required_status_checks.contexts).toContain('spawn-preview');
  });

  it('enforces strict status checks and admin enforcement', () => {
    const payload = buildBranchProtectionPayload();
    expect(payload.required_status_checks.strict).toBe(true);
    expect(payload.enforce_admins).toBe(true);
  });

  it('locks down force pushes and deletions, leaves reviews/restrictions null', () => {
    const payload = buildBranchProtectionPayload();
    expect(payload.allow_force_pushes).toBe(false);
    expect(payload.allow_deletions).toBe(false);
    expect(payload.required_pull_request_reviews).toBeNull();
    expect(payload.restrictions).toBeNull();
  });
});

describe('decideRemoteAction', () => {
  it('adds origin + pushes when no origin exists', () => {
    expect(decideRemoteAction(null, 'owner/repo')).toBe('add-and-push');
  });

  it('pushes when origin already points at the target repo', () => {
    expect(decideRemoteAction('git@github.com:owner/repo.git', 'owner/repo')).toBe('push');
    expect(decideRemoteAction('https://github.com/owner/repo.git', 'owner/repo')).toBe('push');
  });

  it('leaves origin alone when it points elsewhere', () => {
    expect(decideRemoteAction('git@github.com:other/template.git', 'owner/repo')).toBe('leave');
  });
});
