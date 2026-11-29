# @ice-nine/dev-tools

Internal SDLC CLI for the Cloudflare-native template. Bundled to a single ESM script at `bin/sdlc.js` via esbuild and invoked as `node packages/dev-tools/bin/sdlc.js <subcommand>` (or via `pnpm --filter @ice-nine/dev-tools exec sdlc ...`).

Used by:
- Local developers — preview-env management, Neon branch lifecycle, repo scaffolding.
- GitHub Actions — every workflow that needs the canonical "what changed in this PR" / "what slug does this branch map to" / "what's the per-PR wrangler env block" answer.

## Commands

| Command | Purpose |
| --- | --- |
| `sdlc preview <branch>` | Sanitize a git branch name into a DNS- and Pulumi-safe slug (≤22 chars, lowercase, no underscores). Stdout: the slug. Used as: `slug=$(sdlc preview "$GITHUB_HEAD_REF")`. |
| `sdlc preview create --pr <N> [--parent staging]` | End-to-end preview spawn: `neon branch create` → `pulumi up org/ice-nine-preview/<slug>` → `sdlc generate-wrangler-env` per app → `wrangler deploy --env <slug>` ×5. |
| `sdlc preview delete --pr <N>` | Inverse: `wrangler delete --env <slug>` per app → `pulumi destroy` + `stack rm` → Neon branch delete. |
| `sdlc preview url --pr <N>` | Print the preview gateway URL (`https://<slug>.<apex>`). |
| `sdlc preview refresh --pr <N>` | Re-run only the wrangler deploys, skipping Neon/Pulumi state changes. |
| `sdlc preview outputs --pr <N>` | Print Pulumi stack outputs as JSON for the preview stack. |
| `sdlc generate-wrangler-env --app <name> --slug <slug> --pulumi-outputs <path>` | Read the `// __preview_template:start / :end` marker block in `apps/<app>/wrangler.jsonc`, substitute `{{SLUG}}`, `{{HYPERDRIVE_ID}}`, `{{R2_BUCKET}}`, `{{KV_NAMESPACE_ID}}`, `{{QUEUE_NAME}}`, `{{API_AUD}}` etc. from the supplied Pulumi outputs JSON, and write the result back as a real `env.<slug>` block. Required because wrangler envs do not inherit. |
| `sdlc detect-changes [base-ref]` | Emit JSON list of changed apps/packages relative to `main` (or the given base ref). Powers the matrix expansion in `deploy.yml`, `build-and-test.yml`, and `promote-to-prod.yml`. |
| `sdlc neon create --pr <N>` | Create a Neon branch `preview/pr-<N>` from `main`; print the connection URL. |
| `sdlc neon delete --pr <N>` | Delete the Neon branch for PR `<N>`. |
| `sdlc neon url --env <env>` | Print the Neon connection URL for a named env (`dev` / `staging` / `prod` / `preview-<slug>`). |
| `sdlc env scaffold` | Write `.env.local.example` with documented placeholders for every env var the local stack reads. |
| `sdlc fetch-claude-tickets <N>` | Query Linear GraphQL for up to `N` tickets in the "Ready for Claude" state; emit `[{ id, title, ... }]` JSON. Consumed by `.github/workflows/implement-tickets.yml`. |

Every command supports `--help` for the canonical flag list. The CLI uses `commander`.

> **`bin/sdlc.js` is a committed bundle.** The esbuild output at `bin/sdlc.js` is checked into git and run directly in privileged CI, so it must stay in sync with `src/`. CI drift-checks it (the `verify-sdlc-bundle` job in `.github/workflows/build-and-test.yml`) and fails if the committed bundle differs from a fresh build. After changing anything under `src/`, rebuild and commit: `pnpm --filter @ice-nine/dev-tools build`.

## Build / develop

```bash
pnpm install --filter @ice-nine/dev-tools
pnpm --filter @ice-nine/dev-tools build       # bundles to bin/sdlc.js via esbuild
pnpm --filter @ice-nine/dev-tools test        # vitest (17 unit tests)
pnpm --filter @ice-nine/dev-tools type-check
node packages/dev-tools/bin/sdlc.js --help
```

Source layout:

```
src/
  cli.ts                              # commander entry; registers each subcommand
  commands/
    preview.ts
    generate-wrangler-env.ts
    detect-changes.ts
    neon.ts
    env.ts
    fetch-claude-tickets.ts
  lib/
    logger.ts
    neon-api.ts                       # Neon REST client wrapper
    ...
```

## Required env

- `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` — for `preview create` (invokes `wrangler deploy`).
- `NEON_API_KEY` / `NEON_PROJECT_ID` — for `neon` and `preview create`.
- `PULUMI_CONFIG_PASSPHRASE` — `""` by convention, but must be set.
- `LINEAR_API_KEY` — only for `fetch-claude-tickets`.

For local invocations, these are pulled from `.env.local` via `scripts/cf-env.sh` (e.g. `./scripts/with-config.sh sdlc preview create --pr 42`).
