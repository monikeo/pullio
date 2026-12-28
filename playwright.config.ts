import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests for the main user flows. Run `npm run build` first: the tests use the built client.
 * Every worker starts its own Pullio server on temporary storage and uses demo links and generated
 * files, so nothing here contacts a real site or touches your downloads and cookies.
 *
 * `npm run test:e2e` uses Chromium. For the others: `npm run test:e2e -- --project=firefox --project=webkit`.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: 4,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  // Test answers must reach the page, so only the tests for the installed app use the service worker.
  use: { trace: 'retain-on-failure', serviceWorkers: 'block' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'phone', use: { ...devices['iPhone 13'], browserName: 'webkit' } },
  ],
});
