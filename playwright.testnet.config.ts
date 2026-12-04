import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e-testnet',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results/testnet',
  use: { baseURL: 'http://127.0.0.1:3151', trace: 'retain-on-failure' },
  projects: [{ name: 'testnet-chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command:
      'pnpm --filter @stockperp/testnet-web exec next start --hostname 127.0.0.1 --port 3151',
    url: 'http://127.0.0.1:3151',
    reuseExistingServer: false,
    timeout: 60_000,
    env: { NEXT_TELEMETRY_DISABLED: '1' },
  },
});
