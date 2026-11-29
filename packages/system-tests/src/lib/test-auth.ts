/**
 * Descope Test User Authentication
 *
 * Based on Descope's official E2E testing guide:
 * https://docs.descope.com/unit-testing/e2e-testing-guides/e2e-playwright
 *
 * Flow:
 * 1. Generate OTP for test user via Management SDK
 * 2. Verify the OTP to get sessionJwt and refreshJwt
 * 3. Set DS (session) and DSR (refresh) in localStorage
 * 4. Navigate to app — Descope sees existing session, completes Cognito redirect
 *
 * Required environment variables:
 * - DESCOPE_PROJECT_ID: Your Descope project ID
 * - DESCOPE_MANAGEMENT_KEY: Your Descope management key
 * - DESCOPE_TEST_USER_ID: Test user login ID (e.g., test@example.com)
 */

import DescopeClient from '@descope/node-sdk';
import { Page } from 'playwright';

export interface DescopeConfig {
  projectId: string;
  managementKey: string;
  testUserId?: string;
}

/**
 * Get Descope configuration from environment variables.
 * Throws if any required variable is missing.
 */
export function getDescopeConfig(): DescopeConfig {
  const projectId = process.env.DESCOPE_PROJECT_ID;
  const managementKey = process.env.DESCOPE_MANAGEMENT_KEY;
  const testUserId = process.env.DESCOPE_TEST_USER_ID;

  if (!projectId) {
    throw new Error(
      'DESCOPE_PROJECT_ID environment variable is required. ' +
        'Find it in Descope Console > Settings > Project.',
    );
  }

  if (!managementKey) {
    throw new Error(
      'DESCOPE_MANAGEMENT_KEY environment variable is required. ' +
        'Create one in Descope Console > Settings > Company > Management Keys.',
    );
  }

  if (!testUserId) {
    throw new Error(
      'DESCOPE_TEST_USER_ID environment variable is required. ' +
        'Set it to the test user login ID (e.g., test@example.com).',
    );
  }

  return { projectId, managementKey, testUserId };
}

/**
 * Create a Descope client with management capabilities.
 */
function createDescopeClient(config: DescopeConfig) {
  return DescopeClient({
    projectId: config.projectId,
    managementKey: config.managementKey,
  });
}

/**
 * Generate session tokens for a test user via Management SDK.
 *
 * Uses generateOTPForTestUser to get an OTP code, then verifies it
 * to get session tokens. No redirect URL required.
 */
export async function generateTestUserSession(
  config: DescopeConfig,
  loginId: string,
): Promise<{ sessionJwt: string; refreshJwt: string }> {
  console.log('Generating session tokens for test user via Management SDK...');
  const descope = createDescopeClient(config);

  // Generate OTP code for the test user
  console.log('  Generating OTP code for test user...');
  const otpResponse = await descope.management.user.generateOTPForTestUser('email', loginId);

  if (!otpResponse.ok || !otpResponse.data?.code) {
    const errorDetails = otpResponse.error
      ? JSON.stringify(otpResponse.error)
      : 'No error details';
    throw new Error(`Failed to generate OTP: ${errorDetails}`);
  }

  const otpCode = otpResponse.data.code;
  console.log(`  OTP code generated successfully`);

  // Verify the OTP code to get session tokens
  console.log('  Verifying OTP code to get session...');
  const authResponse = await descope.otp.verify.email(loginId, otpCode);

  if (!authResponse.ok || !authResponse.data) {
    const errorDetails = authResponse.error
      ? JSON.stringify(authResponse.error)
      : 'No error details';
    throw new Error(`Failed to verify OTP: ${errorDetails}`);
  }

  const { sessionJwt, refreshJwt } = authResponse.data;
  if (!sessionJwt) {
    throw new Error('No sessionJwt in verification response');
  }

  console.log('Session tokens generated successfully');
  return {
    sessionJwt,
    refreshJwt: refreshJwt || '',
  };
}

/**
 * Inject Descope session tokens into browser localStorage.
 */
export async function injectSessionTokens(
  page: Page,
  sessionJwt: string,
  refreshJwt: string,
): Promise<void> {
  console.log('Injecting session tokens into localStorage...');

  await page.evaluate(
    ([ds, dsr]) => {
      window.localStorage.setItem('DS', ds);
      window.localStorage.setItem('DSR', dsr);
    },
    [sessionJwt, refreshJwt],
  );

  console.log('Tokens injected (DS and DSR set in localStorage)');
}

/**
 * Perform Descope test user authentication.
 *
 * 1. Generate OTP and verify to obtain session tokens
 * 2. Navigate to app origin so localStorage is accessible
 * 3. Inject DS/DSR tokens
 * 4. Reload — Descope sees existing session, completes Cognito redirect
 *
 * @param page - Playwright page instance
 * @param appUrl - The app URL (e.g., http://localhost:8080)
 * @param takeScreenshot - Optional screenshot callback
 * @returns The test user ID
 */
export async function performDescopeTestAuth(
  page: Page,
  appUrl: string = 'http://localhost:8080',
  takeScreenshot?: (name: string) => Promise<void>,
): Promise<string> {
  console.log('=== Starting Descope Test User Authentication ===');
  console.log(`App URL: ${appUrl}`);

  // Fast path: Shared browser already has Cognito tokens
  if (process.env.BROWSER_WS_ENDPOINT) {
    const testUserEmail = process.env.DESCOPE_TEST_USER_ID || 'unknown';
    console.log(`Using shared browser session. User: ${testUserEmail}`);
    return testUserEmail;
  }

  // Standard path: generate tokens + redirect chain
  const config = getDescopeConfig();
  const testUserEmail = config.testUserId!;
  console.log(`Test user: ${testUserEmail}`);

  // Step 1: Obtain session tokens
  let sessionJwt: string;
  let refreshJwt: string;
  if (process.env.DESCOPE_SESSION_JWT && process.env.DESCOPE_REFRESH_JWT) {
    console.log('Using pre-generated Descope session tokens from environment');
    sessionJwt = process.env.DESCOPE_SESSION_JWT;
    refreshJwt = process.env.DESCOPE_REFRESH_JWT;
  } else {
    const tokens = await generateTestUserSession(config, testUserEmail);
    sessionJwt = tokens.sessionJwt;
    refreshJwt = tokens.refreshJwt;
  }

  // Step 2: Navigate to origin
  console.log(`Navigating to front door to set tokens: ${appUrl}`);
  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

  if (takeScreenshot) {
    await takeScreenshot('before_tokens');
  }

  // Step 3: Inject tokens
  await injectSessionTokens(page, sessionJwt, refreshJwt);

  // Step 4: Reload to trigger auth redirect chain
  console.log(`Navigating to app: ${appUrl}`);
  await page.goto(appUrl, { waitUntil: 'networkidle', timeout: 60000 });

  if (takeScreenshot) {
    await takeScreenshot('after_auth');
  }

  // Step 5: Wait for app to load
  console.log('Waiting for app to load...');
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {
    console.log('Network not fully idle, continuing...');
  });

  if (takeScreenshot) {
    await takeScreenshot('app_loaded');
  }

  console.log(`Authenticated as test user: ${testUserEmail}`);
  console.log(`Current URL: ${page.url()}`);
  console.log('=== Descope Test User Authentication Complete ===');

  return testUserEmail;
}

/**
 * Check if Descope test auth is configured (all required env vars present).
 */
export function isDescopeTestAuthConfigured(): boolean {
  return !!(
    process.env.DESCOPE_PROJECT_ID &&
    process.env.DESCOPE_MANAGEMENT_KEY &&
    process.env.DESCOPE_TEST_USER_ID
  );
}
