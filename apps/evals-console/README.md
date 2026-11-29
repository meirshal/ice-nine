# evals-console

Local-only report app for the feedback loop. Hono JSON API (`src/server.ts`, `@hono/node-server`, port 4400) + a Vite React SPA (`src/ui`, port 4401, proxying `/api` to the API server). **Never deployed — no wrangler config.**

The API server binds `127.0.0.1` only (loopback) — it exposes unauthenticated conversation data and write endpoints, so it must never be reachable from the LAN.

Run with `DATABASE_URL=<env db> pnpm --filter @ice-nine/evals-console dev`.

This starts both the API (`tsx watch src/server.ts`) and the Vite dev server (`vite`) via `concurrently`. Open <http://localhost:4401>.

## What it shows

- **Dials** — per-agent latest eval run: mean quality, pass rate, tokens, delta vs the previous run.
- **Run detail** — a run's results worst-first, expected vs actual output, judge notes.
- **Sessions** — archive browsing (every recorded chat/workflow turn); per-turn Approve / Reject / Edit (with correction) annotate actions, and Promote to a production `Dataset`.

## Notes

- Imports `PrismaClient` from `@prisma/client` directly rather than via `@ice-nine/database` — that package's built output uses extensionless ESM imports that fail under plain `tsx`/Node (see Task 5 report). Same workaround as `packages/dev-tools/src/commands/evals-seed.ts`.
- No `Badge` / table primitives exist in `@ice-nine/design-system` yet — small inline-styled helpers (delta badge, plain `<table>`) fill the gap, using the same Tailwind tokens (`tailwind.config.ts` + `src/ui/tailwind.css`, copied from `apps/web-app-1`) so they read consistently with the imported `Card`/`Button`/`Input` components.
