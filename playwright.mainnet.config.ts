import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e-mainnet',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60000,
  reporter: [['list']],
  outputDir: 'test-results/mainnet',
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  projects: [
    {
      name: 'mainnet-preview',
      testMatch: 'preview.spec.ts',
      use: { baseURL: 'http://127.0.0.1:3161' },
    },
    {
      name: 'mainnet-synthetic',
      testMatch: 'controlled.spec.ts',
      use: { baseURL: 'http://127.0.0.1:3162' },
    },
  ],
  webServer: [
    {
      command:
        'pnpm --filter @stockperp/mainnet-web exec next start --hostname 127.0.0.1 --port 3161',
      url: 'http://127.0.0.1:3161',
      reuseExistingServer: false,
      env: { NEXT_TELEMETRY_DISABLED: '1' },
    },
    {
      command:
        'pnpm --filter @stockperp/mainnet-web exec next start --hostname 127.0.0.1 --port 3162',
      url: 'http://127.0.0.1:3162',
      reuseExistingServer: false,
      env: { NEXT_TELEMETRY_DISABLED: '1', STOCKPERP_MAINNET_E2E: '1' },
    },
  ],
});
