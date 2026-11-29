/**
 * Run `prisma migrate deploy` against a Neon database.
 *
 * Used from GitHub Actions (and locally) — NOT from inside a Worker.
 * The target DB URL is read from `DATABASE_URL` and should be a direct Neon
 * branch URL (NOT a Hyperdrive URL); Prisma migrations use transactions which
 * Hyperdrive's connection pooler doesn't preserve correctly.
 */
import { execSync } from 'node:child_process';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error(
    JSON.stringify({
      message: 'DATABASE_URL is required',
      meta: { hint: 'Set DATABASE_URL to a direct Neon branch connection URL' },
    }),
  );
  process.exit(1);
}

const redacted = url.replace(/:[^@/]+@/, ':***@');
console.log(
  JSON.stringify({
    message: 'Running prisma migrate deploy',
    meta: { url: redacted },
  }),
);

try {
  execSync('prisma migrate deploy', {
    stdio: 'inherit',
    // DIRECT_URL: the schema's datasource.directUrl (migrations must go
    // DIRECT to Neon); default to the caller's DATABASE_URL, which this
    // script's contract already requires to be a direct branch URL.
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: process.env.DIRECT_URL ?? url },
  });
} catch (err) {
  console.error(
    JSON.stringify({
      message: 'prisma migrate deploy failed',
      meta: { error: err instanceof Error ? err.message : String(err) },
    }),
  );
  process.exit(1);
}
