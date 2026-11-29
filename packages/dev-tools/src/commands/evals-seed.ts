/**
 * `sdlc evals seed --fixtures <dir>` — upsert golden datasets from repo
 * fixture files (e.g. `apps/agent-1/eval-fixtures/*.json`).
 *
 * Reads DATABASE_URL directly (this is a plain Node CLI context, not a
 * Worker) and constructs a `PrismaClient` with the default engine — no
 * Hyperdrive / driver-adapter plumbing needed here.
 *
 * NOTE: imports `PrismaClient` from `@prisma/client` directly rather than
 * re-exported via `@ice-nine/database`. `@ice-nine/database`'s built
 * `dist/index.js` uses extensionless relative imports (`from './client'`)
 * which fail Node's strict ESM resolution when run un-bundled (as this CLI
 * is) — that package has only ever been consumed through bundlers
 * (Vite/wrangler) until now. Fixing that build output is out of scope for
 * this task (touch list is packages/feedback, packages/dev-tools,
 * apps/agent-1/eval-fixtures, lockfile only), so this command depends on
 * `@prisma/client` directly instead.
 */
import { Command } from 'commander';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { episodeInputSchema, normalizeEpisodeInput, seedGoldenFixtures, type GoldenFixtureFile } from '@ice-nine/feedback';
import { logger } from '../lib/logger.js';

/**
 * Validates + normalizes every fixture item's `input` against the v2
 * `EpisodeInput` schema. v1 turn-shape fixtures
 * lift transparently to v2 via `normalizeEpisodeInput` — the LIFTED v2
 * shape is what gets inserted, so seeded rows are always v2. Fails loudly,
 * naming the fixture file and the first Zod validation issue, when an
 * item's `input` is neither a valid v2 episode nor a liftable v1 shape.
 */
export function validateFixture(file: string, fixture: GoldenFixtureFile): GoldenFixtureFile {
  const items = fixture.items.map((item, i) => {
    try {
      return { ...item, input: normalizeEpisodeInput(item.input) };
    } catch (err) {
      const parsed = episodeInputSchema.safeParse(item.input);
      const firstIssue = !parsed.success ? parsed.error.issues[0] : undefined;
      const detail = firstIssue ? `${firstIssue.path.join('.') || '<root>'}: ${firstIssue.message}` : (err as Error).message;
      throw new Error(`evals-seed: ${file} item[${i}] has an invalid EpisodeInput — ${detail}`);
    }
  });
  return { ...fixture, items };
}

export async function evalsSeed(opts: { fixtures: string }): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  // Loaded lazily: the generated Prisma client only exists after
  // `prisma generate`, and importing it at module scope made EVERY sdlc
  // command (bootstrap included) crash on a fresh clone.
  const { PrismaClient: Client } = await import('@prisma/client');
  const prisma: PrismaClient = new Client();
  try {
    for (const file of readdirSync(opts.fixtures).filter((f) => f.endsWith('.json'))) {
      const raw = JSON.parse(readFileSync(join(opts.fixtures, file), 'utf8')) as GoldenFixtureFile;
      const fixture = validateFixture(file, raw);
      const n = await seedGoldenFixtures(prisma, fixture);
      logger.success(`seeded ${n} items from ${file}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

export function registerEvalsCommand(program: Command): void {
  const cmd = program.command('evals').description('Eval dataset helpers');

  cmd
    .command('seed')
    .description('Upsert golden datasets from repo fixture files')
    .requiredOption('--fixtures <dir>', 'directory of *.json fixture files')
    .action(async (opts: { fixtures: string }) => {
      await evalsSeed(opts);
    });
}
