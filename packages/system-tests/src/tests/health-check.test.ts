import { test, expect } from '@playwright/test';

// Same contract as agent-chat.test.ts: without a target URL these tests skip
// (an empty baseURL turns page.goto into a hard error, not a failure signal).
test.skip(
  !process.env.APP_URL,
  'APP_URL is not set — skipping health-check system tests.',
);

test.describe('Health Check', () => {
  test('app is reachable and returns 200', async ({ page, baseURL }) => {
    const response = await page.goto(`${baseURL}/api/health`);
    expect(response).not.toBeNull();
    expect(response!.status()).toBe(200);
  });

  // The CI runner has no CF Access credentials, so it can never see the app
  // itself — what it CAN (and must) verify is the security property: an
  // unauthenticated request to the front door lands on the Access login.
  // (Authenticated browser tests need a CF Access service token + Descope
  // test user — see the package README.)
  test('unauthenticated front door redirects to Access login', async ({ page, baseURL }) => {
    await page.goto(baseURL!, { waitUntil: 'domcontentloaded' });
    expect(page.url()).toContain('cloudflareaccess.com');
  });
});
