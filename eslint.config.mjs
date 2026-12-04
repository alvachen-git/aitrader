import { defineConfig, globalIgnores } from 'eslint/config';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import nextPlugin from '@next/eslint-plugin-next';

export default defineConfig([
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['apps/*/**/*.{ts,tsx}'],
    plugins: { '@next/next': nextPlugin },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@nktkas/hyperliquid',
                '@nktkas/hyperliquid/api/exchange',
                '@nktkas/hyperliquid/signing',
                'viem/accounts',
              ],
              message:
                'S1 allows read-only SDK subpaths only; no root SDK, exchange or signing imports.',
            },
          ],
        },
      ],
    },
    settings: { next: { rootDir: ['apps/web/', 'apps/testnet-web/', 'apps/mainnet-web/'] } },
  },
  {
    files: ['packages/execution-client/src/wallet/l1.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@nktkas/hyperliquid/signing',
              allowImportNames: ['createL1ActionHash'],
              message: 'Only offline action hashing is enabled here.',
            },
            { name: '@nktkas/hyperliquid' },
            { name: '@nktkas/hyperliquid/api/exchange' },
            { name: 'viem/accounts' },
          ],
        },
      ],
    },
  },
  {
    files: ['tests/unit/s2-signing.test.ts', 'tests/helpers/signing.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@nktkas/hyperliquid',
            '@nktkas/hyperliquid/api/exchange',
            '@nktkas/hyperliquid/signing',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/execution-client/src/wallet/session-agent.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'viem/accounts',
              allowImportNames: ['generatePrivateKey', 'privateKeyToAccount'],
              message: 'Ephemeral testnet session keys only.',
            },
            { name: '@nktkas/hyperliquid' },
            { name: '@nktkas/hyperliquid/api/exchange' },
            { name: '@nktkas/hyperliquid/signing' },
          ],
        },
      ],
    },
  },
  globalIgnores([
    '**/.next/**',
    '**/.next-e2e/**',
    '**/.next-e2e-trial/**',
    '**/next-env.d.ts',
    'output/**',
    'test-results/**',
    'playwright-report/**',
    'pnpm-lock.yaml',
  ]),
]);
