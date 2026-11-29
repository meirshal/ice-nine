#!/usr/bin/env node
// Computes a stable content hash per agent/workflow so every archive row and
// GenAI span can say exactly which prompt+config produced it. Hash inputs:
// the agent's own source file + shared prompt sources (AGENTS.md by
// default). Runs as a pre-step of dev/build/deploy; output is committed so
// CI builds are stable.
//
// Extracted from apps/agent-1/scripts/stamp-agent-versions.mjs so agent apps cloned from agent-1 share one implementation. Invoke it
// with --app-root pointed at the app directory (defaults to cwd):
//
//   node ../../packages/feedback-runtime/bin/stamp-agent-versions.mjs --app-root .
//
// Optional --shared <file...> overrides the default shared-prompt-source
// list (src/agents/AGENTS.md under app root).
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function parseArgs(argv) {
  const args = { appRoot: process.cwd(), shared: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--app-root') {
      args.appRoot = argv[++i];
    } else if (arg === '--shared') {
      // Consume all following non-flag args as shared-file paths.
      while (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        args.shared.push(argv[++i]);
      }
    }
  }
  return args;
}

const { appRoot: appRootArg, shared: sharedArg } = parseArgs(process.argv.slice(2));
const root = resolve(appRootArg);
const shared = sharedArg.length > 0
  ? sharedArg.map((f) => resolve(root, f))
  : [join(root, 'src/agents/AGENTS.md')];

function hashFiles(files) {
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(f));
  return h.digest('hex').slice(0, 12);
}

const versions = {};
for (const dir of ['agents', 'workflows']) {
  for (const file of readdirSync(join(root, 'src', dir))) {
    if (!file.endsWith('.ts')) continue;
    const name = file.replace(/\.ts$/, '');
    versions[name] = hashFiles([join(root, 'src', dir, file), ...shared]);
  }
}
// _gitSha = the last commit that TOUCHED the hashed sources — not HEAD
// (fresh-review round 4: HEAD-at-stamp-time made the committed file
// perpetually stale AND dirtied the tree on every unrelated commit's
// build). This is deterministic for a given source history, changes
// exactly when the content hashes change, and answers the question the
// field exists for: "which commit defined this agent config?". Falls back
// to 'unknown' outside a git checkout (e.g. a source-exported build).
const hashedSources = [
  join(root, 'src/agents'),
  join(root, 'src/workflows'),
  ...shared,
];
try {
  versions._gitSha = execSync(
    `git log -1 --format=%h -- ${hashedSources.map((p) => JSON.stringify(p)).join(' ')}`,
    { cwd: root },
  ).toString().trim() || 'unknown';
} catch {
  versions._gitSha = 'unknown';
}

mkdirSync(join(root, 'src/generated'), { recursive: true });
writeFileSync(join(root, 'src/generated/agent-versions.json'), JSON.stringify(versions, null, 2) + '\n');
console.log('[stamp-agent-versions]', versions);
