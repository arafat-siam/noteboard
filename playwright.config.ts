import { defineConfig, devices } from '@playwright/test';

/** Tests of the built app in real browsers: `npm run build`, then `npm run e2e`. */
const iPad = { viewport: { width: 1180, height: 820 }, hasTouch: false };
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4173/noteboard/', trace: 'retain-on-failure', actionTimeout: 15_000 },
  webServer: { command: 'npx vite preview --base /noteboard/ --port 4173 --strictPort', url: 'http://localhost:4173/noteboard/', reuseExistingServer: !process.env.CI },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], ...iPad } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], ...iPad }, testIgnore: 'update.spec.ts' },
  ],
});
