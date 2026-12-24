import { defineConfig, devices } from '@playwright/test';

// Earlier releases' sites, each built from its own tagged commit, against the local backend:
// what a tab that was never reloaded does with the backend of today. Run with `make e2e-legacy`.
//
// - v0.6.0 (#133): before and after the owner's challenge cutover. It changes the local
//   backend's cutover switch, so everything here runs alone, one test at a time, and never
//   against a deployed site (the specs refuse anything but a local API).
// - v0.8.0 (#176): the last site before Word duel, with duels in the database.
// - v0.9.0 (#188): the last site before statements, with statements in the database.
//
// Each release has its own build directory, its own port and its own tests.
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 850 } };
const site = (version: string, port: number) => ({
  command: `node scripts/previous-site.ts ${version} && npx vite preview --outDir .cache/${version}/site/dist --port ${port} --strictPort`,
  url: `http://localhost:${port}`,
  reuseExistingServer: false,
  timeout: 180_000,
});

export default defineConfig({
  testDir: 'e2e-legacy',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  use: { trace: 'off', video: 'off', screenshot: 'off' },
  projects: [
    { name: 'v0.6.0-desktop', testDir: 'e2e-legacy/v0.6.0', use: { ...desktop, baseURL: 'http://localhost:4174' } },
    { name: 'v0.8.0-desktop', testDir: 'e2e-legacy/v0.8.0', use: { ...desktop, baseURL: 'http://localhost:4175' } },
    { name: 'v0.9.0-desktop', testDir: 'e2e-legacy/v0.9.0', use: { ...desktop, baseURL: 'http://localhost:4176' } },
  ],
  webServer: [site('v0.6.0', 4174), site('v0.8.0', 4175), site('v0.9.0', 4176)],
});
