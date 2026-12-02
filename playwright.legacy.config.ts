import { defineConfig, devices } from '@playwright/test';

// The previous release's site (v0.6.0, built from git) against the local backend (#133): what an
// old tab does before and after the owner's cutover. Run with `make e2e-legacy`. It changes the
// local backend's cutover switch, so it runs alone, one test at a time, and never against a
// deployed site (the spec refuses anything but a local API).
export default defineConfig({
  testDir: 'e2e-legacy',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  use: { baseURL: 'http://localhost:4174', trace: 'off', video: 'off', screenshot: 'off' },
  projects: [{ name: 'v0.6.0-desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 850 } } }],
  webServer: {
    command: 'node scripts/previous-site.ts && npx vite preview --outDir .cache/v0.6.0/dist --port 4174 --strictPort',
    url: 'http://localhost:4174',
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
