/**
 * Unit tests for `detect-changes` bucketing logic.
 *
 * The git invocation itself is integration-tested in CI; here we only verify
 * that we correctly map paths to apps/packages/infra/root buckets.
 */
import { describe, it, expect } from 'vitest';
import { bucketPaths, detectChanges, toGithubOutputs } from '../src/commands/detect-changes.js';

describe('bucketPaths', () => {
  it('buckets apps/<x> paths once per app', () => {
    const buckets = bucketPaths([
      'apps/api-app-1/src/index.ts',
      'apps/api-app-1/wrangler.jsonc',
      'apps/web-app-1/app/root.tsx',
    ]);
    expect(buckets).toEqual([
      { package: '@ice-nine/api-app-1', path: 'apps/api-app-1', kind: 'app' },
      { package: '@ice-nine/web-app-1', path: 'apps/web-app-1', kind: 'app' },
    ]);
  });

  it('buckets packages/<x> paths once per package', () => {
    const buckets = bucketPaths([
      'packages/database/prisma/schema.prisma',
      'packages/database/src/client.ts',
      'packages/common/src/logger.ts',
    ]);
    expect(buckets).toEqual([
      { package: '@ice-nine/common', path: 'packages/common', kind: 'package' },
      { package: '@ice-nine/database', path: 'packages/database', kind: 'package' },
    ]);
  });

  it('treats anything under infra/ as a single infra bucket', () => {
    const buckets = bucketPaths(['infra/src/preview/index.ts', 'infra/Pulumi.yaml']);
    expect(buckets).toEqual([
      { package: '@ice-nine/infra', path: 'infra', kind: 'infra' },
    ]);
  });

  it('captures root-level changes', () => {
    const buckets = bucketPaths(['package.json', 'pnpm-lock.yaml', '.github/workflows/x.yml']);
    const kinds = buckets.map((b) => b.kind);
    expect(kinds).toEqual(['root', 'root', 'root']);
    expect(buckets.find((b) => b.path === '.github')).toBeDefined();
    expect(buckets.find((b) => b.path === 'package.json')).toBeDefined();
  });

  it('ignores blank / whitespace-only lines', () => {
    const buckets = bucketPaths(['', '  ', '\t']);
    expect(buckets).toEqual([]);
  });
});

describe('detectChanges with explicit paths (no git)', () => {
  it('honors the changedPaths override', async () => {
    const result = await detectChanges({
      base: 'main',
      head: 'feature/x',
      changedPaths: ['apps/scheduler/src/index.ts'],
    });
    expect(result.base).toBe('main');
    expect(result.head).toBe('feature/x');
    expect(result.changed).toEqual([
      { package: '@ice-nine/scheduler', path: 'apps/scheduler', kind: 'app' },
    ]);
  });
});

describe('toGithubOutputs', () => {
  const asMap = (out: string) =>
    Object.fromEntries(out.split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));

  it('flags only the touched app for an app-scoped change', async () => {
    const result = await detectChanges({
      changedPaths: ['apps/agent-1/src/agents/chat.ts'],
    });
    const out = asMap(toGithubOutputs(result));
    expect(out['agent-1']).toBe('true');
    expect(out['web-app-1']).toBe('false');
    expect(out['migrations']).toBe('false');
    expect(out['services']).toBe('agent-1');
  });

  it('marks migrations + all apps when packages/database changes', async () => {
    const result = await detectChanges({
      changedPaths: ['packages/database/prisma/schema.prisma'],
    });
    const out = asMap(toGithubOutputs(result));
    expect(out['migrations']).toBe('true');
    expect(out['api-app-1']).toBe('true');
    expect(out['agent-1']).toBe('true');
    expect(out['services']).toContain('migrations');
  });

  it('propagates shared package / root changes to every app', async () => {
    const result = await detectChanges({
      changedPaths: ['packages/common/src/logger.ts', 'pnpm-lock.yaml'],
    });
    const out = asMap(toGithubOutputs(result));
    for (const app of ['web-app-1', 'api-app-1', 'worker-app-1', 'scheduler', 'agent-1']) {
      expect(out[app]).toBe('true');
    }
    expect(out['migrations']).toBe('false');
  });

  it('emits empty services when nothing changed', async () => {
    const result = await detectChanges({ changedPaths: [] });
    const out = asMap(toGithubOutputs(result));
    expect(out['services']).toBe('');
  });
});
