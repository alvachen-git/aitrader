import type { ExecutionProfile } from './types';

/** The package default is testnet. Mainnet is a separate, explicitly aliased build. */
export const EXECUTION_PROFILE: ExecutionProfile = Object.freeze({
  network: 'testnet',
  chain: 'Testnet',
  source: 'b',
  infoUrl: 'https://api.hyperliquid-testnet.xyz/info',
  exchangeUrl: 'https://api.hyperliquid-testnet.xyz/exchange',
  wsUrl: 'wss://api.hyperliquid-testnet.xyz/ws',
  officialUrl: 'https://app.hyperliquid-testnet.xyz/',
  sessionName: 'StockPerpTest',
  mode: 'testnet',
  trial: null,
  accounts: Object.freeze([]),
  openingMarkets: Object.freeze(['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD']),
  maxBatchOrders: 100,
  maxBatchNotional: null,
});
