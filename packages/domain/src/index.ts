/** S1 capability is a build-time constant, not a user-overridable environment flag. */
export const S1_ENVIRONMENT = Object.freeze({
  network: 'mainnet',
  capability: 'read_only',
  infoUrl: 'https://api.hyperliquid.xyz/info',
  websocketUrl: 'wss://api.hyperliquid.xyz/ws',
} as const);

export type DecimalString = string;
export type MarketKey = Readonly<{ network: 'mainnet'; dex: string; coin: string }>;
export type SourceState = 'not_loaded' | 'syncing' | 'live' | 'stale' | 'unavailable';
export type AccountMode = 'standard' | 'unified' | 'portfolio_margin' | 'legacy' | 'unknown';
export { bookMidAndSpread, cumulativeDepth } from './quotes';
export {
  estimateDepth,
  estimateFunding,
  fundingRatePercent,
  validatePerpSize,
  validatePerpPrice,
  type ObservationReason,
} from './estimates';

export {
  S1_MARKET_CANDIDATES,
  marketKeyId,
  compareDecimalStrings,
  normalizeMarginMode,
  type MarginMode,
  type MarketRecord,
  type MarketReference,
} from './markets';

/** No effective account-mode guess for the server's "default" or future values. */
export function classifyAccountMode(raw: string): AccountMode {
  switch (raw) {
    case 'disabled':
      return 'standard';
    case 'unifiedAccount':
      return 'unified';
    case 'portfolioMargin':
      return 'portfolio_margin';
    case 'dexAbstraction':
      return 'legacy';
    default:
      return 'unknown';
  }
}
