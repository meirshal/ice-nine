# @ice-nine/web-app-1

React Router v7 (framework mode) app deployed as a Cloudflare Worker. Replaces
the source AWS `apps/nextjs-app-1` Next.js app.

**Single public front door (BFF).** The `gateway` Worker was removed; web-app-1
is now the only publicly-reachable Worker (behind one CF Access app). Its Worker
entry (`workers/app.ts`) intercepts requests before React Router:

- `/agent/*` and `/workflows/*` → proxied to the internal **agent-1** Worker via
  the `AGENT_1` service binding (WebSocket upgrade preserved; `/workflows/*` is
  rewritten to `/agent/workflows/*`). Pure path logic lives in `workers/routing.ts`.
- `/logout` and `/signout` → clear `CF_Authorization` and 302 to CF Access logout
  (`buildSignoutResponse`), landing on the static `public/logged-out.html`.
- everything else → React Router SSR (basename `/`).

Loaders reach the internal **api-app-1** Worker via `app/lib/api.server.ts`'s
`apiFetch(request, env, path, init?)`, which forwards the caller's
`Cf-Access-Jwt-Assertion` header so api can verify identity (BFF auth). api-app-1
and agent-1 have **no public URL**. There are no user groups — any user who
authenticates via the client's Descope project may use the app.

## Stack

- React 18 + React Router v7 (framework mode, SSR)
- `@react-router/dev` Vite plugin for build + routing
- `@cloudflare/vite-plugin` to inject Workers bindings during `wrangler dev`
- Workers Assets for static client bundle
- `jose` for CF Access JWT verification (replaces Cognito)
- Tailwind v3 + `@ice-nine/design-system` (Button, Card)

## Routes

| Path         | Auth     | Purpose                                                                 |
| ------------ | -------- | ----------------------------------------------------------------------- |
| `/`          | public   | Landing page; renders the design-system Button + Card.                  |
| `/auth-test` | required | Loader calls `requireAccess()`; renders the verified user email.        |
| `/api-ping`  | public   | Loader fetches `/api/health` via `apiFetch` (API service binding).      |
| `/chat`      | required | Agent chat UI (loader `requireAccess()`); its client opens a WS to `/agent/*`, which the Worker entry proxies to agent-1. |

> `/agent/*` and `/workflows/*` are NOT React Router routes — they are proxied
> to agent-1 in `workers/app.ts`. The chat UI page is `/chat` specifically to
> avoid colliding with that proxy.

## Dev

```
pnpm install --filter @ice-nine/web-app-1
pnpm dev          # wrangler dev on port 3001 with Vite HMR
pnpm build        # builds client to ./build/client and server to ./build/server
pnpm test         # vitest run
pnpm type-check   # tsc --noEmit
```

For the full local stack (web + api + agent + worker + scheduler together with
service-binding resolution), see `pnpm dev` at the repo root. web-app-1 on
:3001 is the front door.

## Env / bindings

Declared in `wrangler.jsonc`:

- `vars.INFR_ENV` — environment name surfaced as `window.__ENV__.INFR_ENV`.
- `vars.PUBLIC_API_URL` — public API base path (defaults to `/api`).
- `vars.CF_ACCESS_TEAM` — CF Access team domain (JWT issuer).
- `vars.CF_ACCESS_AUD` — CF Access application AUD tag.
- `services.API` — service binding to the internal `ice-nine-api-app-1`.
- `services.AGENT_1` — service binding to the internal `ice-nine-agent-1`.
- `assets.ASSETS` — Workers Assets binding for `./build/client/`.

## basePath behavior

web-app-1 owns the whole front-door hostname, so the app is mounted at the root
(`basename: '/'` in `react-router.config.ts`). Both locally (:3001) and in
production it serves at the root with no prefix.

## Auth flow

CF Access terminates auth at the edge before the request reaches the Worker.
The Worker validates the CF-signed JWT (`Cf-Access-Jwt-Assertion` header or
`CF_Authorization` cookie) against `${CF_ACCESS_TEAM}/cdn-cgi/access/certs`
using `jose`. See `app/lib/auth.server.ts`.

## Tests

`pnpm test` runs vitest. `tests/auth.test.ts` mocks the JWKS resolver and asserts
both the 401 path and the happy path of `requireAccess()`.

## Reference

- System architecture (this app's role as the front door, the `window.__ENV__`
  pattern, CF Access JWT validation): [`docs/architecture.md`](../../docs/architecture.md)
