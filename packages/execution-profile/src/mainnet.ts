import type { ExecutionProfile } from './types';
import { MAINNET_RELEASE } from '@stockperp/execution-profile/release';

if (
  MAINNET_RELEASE.accounts.some((a) => !/^0x[0-9a-f]{40}$/.test(a)) ||
  MAINNET_RELEASE.openingMarkets.some(
    (m) => !['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'].includes(m),
  ) ||
  (MAINNET_RELEASE.mode === 'controlled' && MAINNET_RELEASE.accounts.length === 0)
)
  throw new Error('INVALID_MAINNET_RELEASE');

export const EXECUTION_PROFILE: ExecutionProfile = Object.freeze({
  network: 'mainnet',
  chain: 'Mainnet',
  source: 'a',
  infoUrl: 'https://api.hyperliquid.xyz/info',
  exchangeUrl: 'https://api.hyperliquid.xyz/exchange',
  wsUrl: 'wss://api.hyperliquid.xyz/ws',
  officialUrl: 'https://app.hyperliquid.xyz/',
  sessionName: 'StockPerpMain',
  mode: MAINNET_RELEASE.mode,
  accounts: Object.freeze([...MAINNET_RELEASE.accounts]),
  openingMarkets: Object.freeze([...MAINNET_RELEASE.openingMarkets]),
  maxBatchOrders: 5,
  maxBatchNotional: '100',
});
