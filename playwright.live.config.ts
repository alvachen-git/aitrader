import { defineConfig } from '@playwright/test';
import base from './playwright.config';
export default defineConfig({
  ...base,
  testDir: './tests/live',
  outputDir: './output/playwright/s107-live-results',
  timeout: 240000,
  reporter: [['list']],
  use: { ...base.use, baseURL: 'http://127.0.0.1:3102', trace: 'off' },
  webServer: [],
});
