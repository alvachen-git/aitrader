import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@stockperp\/execution-profile\/release$/,
        replacement: fileURLToPath(
          new URL('./packages/execution-profile/src/mainnet-release.ts', import.meta.url),
        ),
      },
      {
        find: /^@stockperp\/execution-profile$/,
        replacement: fileURLToPath(
          new URL('./packages/execution-profile/src/mainnet.ts', import.meta.url),
        ),
      },
    ],
  },
  test: { include: ['tests/mainnet/**/*.test.ts'], environment: 'node' },
});
