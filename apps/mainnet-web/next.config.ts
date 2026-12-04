import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';
const profile = fileURLToPath(
  new URL('../../packages/execution-profile/src/mainnet.ts', import.meta.url),
);
// Dedicated synthetic acceptance build; the only allowed address is the public test fixture.
const trialFixture = process.env.STOCKPERP_MAINNET_E2E === 'trial';
const synthetic = trialFixture || process.env.STOCKPERP_MAINNET_E2E === '1';
const fixtureRelease = fileURLToPath(
  new URL(
    trialFixture
      ? '../../tests/helpers/trial-release.ts'
      : '../../tests/helpers/mainnet-release.ts',
    import.meta.url,
  ),
);
const config: NextConfig = {
  distDir: trialFixture ? '.next-e2e-trial' : synthetic ? '.next-e2e' : '.next',
  webpack(config) {
    config.resolve.alias['@stockperp/execution-profile$'] = profile;
    if (synthetic) config.resolve.alias['@stockperp/execution-profile/release$'] = fixtureRelease;
    return config;
  },
  transpilePackages: [
    '@stockperp/execution-domain',
    '@stockperp/execution-client',
    '@stockperp/execution-profile',
    '@stockperp/trading-ui',
  ],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          // Browser-level second boundary, including query-string and runtime URL tampering.
          {
            key: 'Content-Security-Policy',
            value:
              "connect-src 'self' https://api.hyperliquid.xyz/info; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
          },
        ],
      },
      {
        source: '/trade',
        headers: [
          {
            key: 'Content-Security-Policy',
            value:
              "connect-src 'self' https://api.hyperliquid.xyz/info https://api.hyperliquid.xyz/exchange wss://api.hyperliquid.xyz/ws; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
          },
        ],
      },
      {
        source: '/wallet/binance',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          {
            key: 'Content-Security-Policy',
            value:
              "connect-src 'self' wss://nbstream.binance.com/wallet-connector wss://nbstream.binance.click/wallet-connector wss://nbstream.binance.info/wallet-connector wss://nbstream.yshyqxx.com/wallet-connector; frame-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
          },
        ],
      },
    ];
  },
};
export default config;
