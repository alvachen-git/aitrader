import type { NextConfig } from 'next';
const config: NextConfig = {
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
              "connect-src 'self' https://api.hyperliquid-testnet.xyz/info; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
          },
        ],
      },
      {
        source: '/trade',
        headers: [
          {
            key: 'Content-Security-Policy',
            value:
              "connect-src 'self' https://api.hyperliquid-testnet.xyz/info https://api.hyperliquid-testnet.xyz/exchange wss://api.hyperliquid-testnet.xyz/ws; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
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
