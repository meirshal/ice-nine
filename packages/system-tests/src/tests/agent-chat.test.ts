/**
 * Agent Chat System Test
 *
 * End-to-end test for the agent-1 chat UI rendered at /agent by web-app-1.
 *
 * Flow:
 * 1. Mint Descope session tokens via the Management SDK for a test user.
 * 2. Inject DS/DSR tokens into localStorage so Descope recognises the
 *    existing session and the Cognito → Descope redirect chain completes.
 * 3. Navigate to /chat (web-app-1's chat UI route).
 * 4. Wait for the chat input (`placeholder="Ask the agent..."`) to appear.
 * 5. Type a deterministic prompt and submit.
 * 6. Wait for an assistant response message to render and assert a
 *    non-empty body.
 * 7. Bonus: assert no JS console errors during the round-trip.
 *
 * Pre-requisites for this test to actually run (not skip):
 *  - `APP_URL` env var pointing at a deployed env or local dev stack
 *    (e.g. `http://localhost:8080`).
 *  - Either `BROWSER_WS_ENDPOINT` (shared pre-authed browser), or all of:
 *      DESCOPE_PROJECT_ID
 *      DESCOPE_MANAGEMENT_KEY
 *      DESCOPE_TEST_USER_ID
 *  - The configured test user MUST belong to the `agent-1-users` group
 *    in Cloudflare Access — the /agent route calls `requireGroup(...,
 *    'agent-1-users')` and will 403 otherwise.
 */

import { test, expect, type ConsoleMessage } from '@playwright/test';
import {
  isDescopeTestAuthConfigured,
  performDescopeTestAuth,
} from '../lib/test-auth';

const APP_URL = process.env.APP_URL;

test.describe('Agent Chat', () => {
  // Mirror the existing "skip when APP_URL is unset" pattern. We also skip
  // if Descope test auth isn't configured AND we don't have a shared
  // pre-authed browser, since the test cannot authenticate otherwise.
  test.skip(
    !APP_URL,
    'APP_URL is not set — skipping agent-chat system test. ' +
      'Set APP_URL to a deployed env or local dev stack to run.',
  );
  test.skip(
    !!APP_URL &&
      !process.env.BROWSER_WS_ENDPOINT &&
      !isDescopeTestAuthConfigured(),
    'Descope test auth is not configured (DESCOPE_PROJECT_ID, ' +
      'DESCOPE_MANAGEMENT_KEY, DESCOPE_TEST_USER_ID) and no ' +
      'BROWSER_WS_ENDPOINT was provided — skipping agent-chat system test.',
  );

  test('user can send a message and receive a response', async ({ page }) => {
    const appUrl = APP_URL as string;

    // Track JS console errors for the bonus assertion at the end.
    const consoleErrors: string[] = [];
    page.on('console', (msg: ConsoleMessage) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    // 1+2: Mint Descope tokens, inject into localStorage, complete the
    // Cognito redirect chain. Helper handles both the shared-browser fast
    // path and the standard token-injection path.
    await performDescopeTestAuth(page, appUrl);

    // 3: Navigate to /chat — web-app-1's chat UI route. (/agent is proxied to
    // the agent-1 Flue backend; the browser UI lives at /chat.)
    await page.goto(`${appUrl}/chat`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });

    // 4: Wait for the chat input to appear. The route renders:
    //   <input placeholder="Ask the agent..." ... />
    const chatInput = page.getByPlaceholder('Ask the agent...');
    await expect(chatInput).toBeVisible({ timeout: 30_000 });

    // 5: Type a deterministic prompt.
    const prompt = "Hello, just say 'pong' back";
    await chatInput.fill(prompt);

    // 6: Submit. The form's submit button is the sibling Button with
    // text "Send" (becomes "..." while busy).
    const sendButton = page.getByRole('button', { name: 'Send' });
    await expect(sendButton).toBeEnabled();
    await sendButton.click();

    // 7: Wait for an assistant response message to render.
    //
    // The agent route renders messages as:
    //   <div ...><strong>{role}:</strong> <span>{body}</span>...</div>
    // with `role === 'user'` styled `text-blue-600` and `role === 'assistant'`
    // (or any non-user role) styled `text-neutral-800`. The user's own
    // message also appears in the list, so we explicitly look for a
    // role label that is NOT "User:".
    //
    // We use a regex on the visible "Role:" strong text and wait for at
    // least one assistant-shaped entry to appear with non-empty body text.
    const assistantMessage = page
      .locator('div', {
        has: page.locator('strong', { hasText: /^Assistant:/i }),
      })
      .first();

    await expect(assistantMessage).toBeVisible({ timeout: 60_000 });

    const responseBody = (await assistantMessage.innerText()).trim();
    // Strip the "Assistant:" label prefix when measuring response length
    // so we're asserting on the actual response, not the label.
    const responseWithoutLabel = responseBody.replace(/^Assistant:\s*/i, '');
    expect(responseWithoutLabel.length).toBeGreaterThanOrEqual(1);

    // 8 (bonus): assert no JS console errors occurred during the
    // round-trip. Filtered to ignore well-known noisy patterns that
    // aren't actionable for this test (e.g. CORS preflights from
    // analytics, third-party telemetry). Keep the allowlist tight.
    const ignoredErrorPatterns: RegExp[] = [
      /Failed to load resource.*favicon/i,
      /\[HMR\]/i,
    ];
    const fatalErrors = consoleErrors.filter(
      (err) => !ignoredErrorPatterns.some((re) => re.test(err)),
    );
    expect(
      fatalErrors,
      `Unexpected JS console errors during agent-chat round-trip:\n${fatalErrors.join('\n')}`,
    ).toEqual([]);
  });
});
