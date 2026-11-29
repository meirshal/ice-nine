# @ice-nine/system-tests

Playwright end-to-end tests against a deployed environment. Authenticates by minting Descope tokens with the Management SDK and injecting them into browser storage so the CF Access → Descope → app redirect chain completes silently.

## Running

```bash
# Run against an env (preview / dev / staging / prod)
APP_URL=https://pr-123.example.com pnpm test

# CI reporter (JUnit XML to ./test-results/)
APP_URL=https://dev.example.com pnpm test:ci

# A specific test
APP_URL=https://dev.example.com npx playwright test src/tests/health-check.test.ts
```

If `APP_URL` is unset, `pnpm test` prints a skip message and exits 0 — keeps CI green when no live env is available.

## Environment variables

| Variable                 | Purpose                                                                |
| ------------------------ | ---------------------------------------------------------------------- |
| `APP_URL`                | Base URL of the gateway being tested (e.g. `https://dev.example.com`)  |
| `DESCOPE_PROJECT_ID`     | Descope project that fronts CF Access for the env under test           |
| `DESCOPE_MANAGEMENT_KEY` | Descope Management API key (mints test session tokens)                 |
| `DESCOPE_TEST_USER_ID`   | Descope user ID for the test identity                                  |

## Authentication

`src/lib/test-auth.ts` performs:

1. `DescopeClient.management.otp.generateForTestUser(...)` — mints a one-time code without sending an email.
2. `DescopeClient.otp.verify(...)` — exchanges the code for `sessionJwt` + `refreshJwt` (the DS / DSR tokens).
3. Injects both tokens into `localStorage` for the `*.descope.com` origin via `page.addInitScript`.
4. Navigates the page to `APP_URL`. CF Access redirects to Descope; Descope sees the existing session and skips the UI; CF Access mints its JWT and sets `CF_Authorization` for `*.<apex>`; the request reaches the gateway with auth headers attached.

No Cognito involvement — that was the source AWS template's flow. CF Access is the relying party; Descope is the identity provider.

## Writing tests

```ts
import { test, expect } from '@playwright/test';
import { authenticateTestUser } from '../lib/test-auth';

test('protected route works after auth', async ({ page }) => {
  await authenticateTestUser(page);
  await page.goto(`${process.env.APP_URL}/app1`);
  await expect(page.getByText('Welcome')).toBeVisible();
});
```

For unauthenticated paths (e.g. `/api/health`), skip the auth helper and just `page.goto`.

The `agent-chat.test.ts` suite exercises the agent-1 WebSocket chat protocol behind the gateway's `/agent/*` route. The test identity (`DESCOPE_TEST_USER_ID`) must be a member of the `agent-1-users` CF Access group in the env under test, otherwise CF Access will short-circuit the WebSocket upgrade with a 403 before it reaches the agent-1 Worker.

## Running in CI

The `run-system-tests.yml` workflow installs Playwright with `npx playwright install --with-deps chromium`, no separate test image is required (the source AWS template's Docker/ECR pipeline for this package was dropped).
