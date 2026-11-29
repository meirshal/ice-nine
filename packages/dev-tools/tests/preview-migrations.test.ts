/**
 * Unit tests for `runPreviewMigrations` (packages/dev-tools/src/commands/preview.ts).
 *
 * Covers:
 *   - Fetches `databaseUrl`/`directUrl` individually via
 *     `pulumi stack output <name> --show-secrets` (they are SECRET outputs —
 *     the bulk `pulumi stack output --json` would return "[secret]").
 *   - Runs `pnpm --filter @ice-nine/database migrate:deploy` with
 *     DATABASE_URL/DIRECT_URL set in the child env, never on argv.
 *   - Throws (fails loudly) when the databaseUrl output is missing/empty.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const execaMock = vi.fn((..._args: unknown[]) => Promise.resolve({ stdout: '', stderr: '' }));
vi.mock('execa', () => ({ execa: execaMock }));

const { runPreviewMigrations } = await import('../src/commands/preview.js');

const STACK = 'organization/ice-nine-preview/test-slug';

function mockSecretOutputs(values: Record<string, string | Error>) {
  execaMock.mockImplementation((cmd: unknown, args: unknown) => {
    const a = args as string[];
    if (cmd === 'pulumi' && a[0] === 'stack' && a[1] === 'output') {
      const name = a[2]!;
      expect(a).toContain('--show-secrets');
      const v = values[name];
      if (v === undefined) return Promise.resolve({ stdout: '', stderr: '' });
      if (v instanceof Error) return Promise.reject(v);
      return Promise.resolve({ stdout: `${v}\n`, stderr: '' });
    }
    return Promise.resolve({ stdout: '', stderr: '' });
  });
}

describe('runPreviewMigrations', () => {
  beforeEach(() => {
    execaMock.mockClear();
  });

  it('fetches secret outputs with --show-secrets and runs migrate:deploy with env-only URLs', async () => {
    mockSecretOutputs({
      databaseUrl: 'postgres://pooled.example/db',
      directUrl: 'postgres://direct.example/db',
    });
    await runPreviewMigrations(STACK);

    const migrateCall = execaMock.mock.calls.find((c) => c[0] === 'pnpm')!;
    expect(migrateCall).toBeDefined();
    const [, args, opts] = migrateCall as unknown as [string, string[], Record<string, unknown>];
    expect(args).toEqual(['--filter', '@ice-nine/database', 'migrate:deploy']);
    // Secret values must never appear on argv.
    expect(args.join(' ')).not.toContain('postgres://');
    const env = (opts as { env: Record<string, string> }).env;
    expect(env.DATABASE_URL).toBe('postgres://pooled.example/db');
    expect(env.DIRECT_URL).toBe('postgres://direct.example/db');
  });

  it('omits DIRECT_URL when the directUrl output is absent', async () => {
    mockSecretOutputs({
      databaseUrl: 'postgres://pooled.example/db',
      directUrl: new Error('no such output'),
    });
    await runPreviewMigrations(STACK);
    const migrateCall = execaMock.mock.calls.find((c) => c[0] === 'pnpm')!;
    const env = (migrateCall[2] as { env: Record<string, string> }).env;
    expect(env.DATABASE_URL).toBe('postgres://pooled.example/db');
    expect(env.DIRECT_URL).toBeUndefined();
  });

  it('fails loudly when the databaseUrl output is missing', async () => {
    mockSecretOutputs({ databaseUrl: new Error('no such output') });
    await expect(runPreviewMigrations(STACK)).rejects.toThrow(/databaseUrl/);
    expect(execaMock.mock.calls.find((c) => c[0] === 'pnpm')).toBeUndefined();
  });
});
