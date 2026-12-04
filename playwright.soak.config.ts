import { defineConfig } from '@playwright/test';
import base from './playwright.config';
export default defineConfig({
  ...base,
  testDir: './tests/soak',
  outputDir: './output/playwright/s107-connected-results',
  timeout: 3900000,
  reporter: [['list']],
  use: { ...base.use, baseURL: 'http://127.0.0.1:3103', trace: 'off' },
  webServer: {
    command: 'pnpm --filter @stockperp/web exec next start --hostname 127.0.0.1 --port 3103',
    url: 'http://127.0.0.1:3103',
    reuseExistingServer: false,
    timeout: 60000,
    env: { NEXT_TELEMETRY_DISABLED: '1' },
  },
});
