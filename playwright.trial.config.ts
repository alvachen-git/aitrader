import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e-mainnet',
  testMatch: 'trial.spec.ts',
  workers: 1,
  timeout: 60_000,
  outputDir: 'test-results/trial',
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:3163',
    trace: 'retain-on-failure',
  },
  webServer: {
    command:
      'pnpm --filter @stockperp/mainnet-web exec next start --hostname 127.0.0.1 --port 3163',
    url: 'http://127.0.0.1:3163',
    reuseExistingServer: false,
    env: { STOCKPERP_MAINNET_E2E: 'trial', NEXT_TELEMETRY_DISABLED: '1' },
  },
});
