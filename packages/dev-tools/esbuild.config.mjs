import { build } from 'esbuild';
import { chmodSync, mkdirSync } from 'node:fs';

mkdirSync('bin', { recursive: true });

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'bin/sdlc.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: '#!/usr/bin/env node' },
  // NOTE: `@ice-nine/feedback` is intentionally NOT external — it ships as
  // TS source with no build step (see its package.json `main`), so it must
  // be bundled here (it's pure — no deps, no Node builtins) rather than left
  // for Node to resolve at runtime, which can't load `.ts` files directly.
  external: ['commander', 'execa', 'zod', 'chalk', 'jsonc-parser', '@prisma/client'],
});

chmodSync('bin/sdlc.js', 0o755);
console.log('built bin/sdlc.js');
