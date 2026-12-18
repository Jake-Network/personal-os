import { defineConfig, devices } from '@playwright/test';

// Browser tests for the Phase 0 editor spike (/dev/editor-spike). That route only exists under `next dev`, so these
// cannot run in the main e2e project, which serves a production build. No backend and no database: the spec answers
// the two gate requests (session status, locale) itself, and the page calls no other API.
const WEB_PORT = process.env.E2E_SPIKE_PORT ?? '5175';
const baseURL = `http://127.0.0.1:${WEB_PORT}`;

export default defineConfig({
  testDir: './e2e-spike',
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { baseURL, trace: 'retain-on-failure', locale: 'ko-KR', ...devices['Desktop Chrome'] },
  webServer: {
    // next 16.4.2 exits once with a security-upgrade notice and runs normally on the next start, so start it twice at most.
    command: `corepack yarn next dev -H 127.0.0.1 -p ${WEB_PORT} || corepack yarn next dev -H 127.0.0.1 -p ${WEB_PORT}`,
    url: baseURL,
    timeout: 120_000,
    reuseExistingServer: false,
  },
});
