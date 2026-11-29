import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './src/tests',
  timeout: 60_000,
  retries: 1,
  use: {
    baseURL: process.env.APP_URL || 'http://localhost:8080',
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  reporter: [
    ['html'],
    // Path must match the Test Report step in run-system-tests.yml
    ['junit', { outputFile: 'output/reports/junit.xml' }],
  ],
});
