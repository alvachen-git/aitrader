import Decimal from 'decimal.js';
import type { MarketKey } from './index';

export const S1_MARKET_CANDIDATES = Object.freeze(['NVDA', 'TSLA', 'AMD'] as const);

/** Tuple encoding prevents collisions between networks, DEXs and full coin names. */
export function marketKeyId(key: MarketKey): string {
  return JSON.stringify([key.network, key.dex, key.coin]);
}

export function compareDecimalStrings(left: string, right: string): number {
  return new Decimal(left).comparedTo(new Decimal(right));
}

export type MarginMode = 'isolated_only' | 'strict_isolated' | 'unknown';

export function normalizeMarginMode(raw: {
  marginMode?: string | undefined;
  onlyIsolated?: boolean | undefined;
}): { mode: MarginMode; reason: string | null } {
  if (raw.marginMode !== undefined) {
    if (raw.marginMode !== 'noCross' && raw.marginMode !== 'strictIsolated')
      return { mode: 'unknown', reason: 'UNKNOWN_MARGIN_MODE' };
    if (raw.onlyIsolated === false) return { mode: 'unknown', reason: 'CONFLICTING_MARGIN_MODE' };
    return {
      mode: raw.marginMode === 'noCross' ? 'isolated_only' : 'strict_isolated',
      reason: null,
    };
  }
  if (raw.onlyIsolated === true) return { mode: 'isolated_only', reason: null };
  return { mode: 'unknown', reason: 'MARGIN_MODE_NOT_SPECIFIED' };
}

export type MarketReference = Readonly<{ key: MarketKey; revision: string }>;

export type MarketRecord = Readonly<{
  key: MarketKey;
  symbol: string;
  dexIndex: number | null;
  indexInMeta: number | null;
  assetId: number | null;
  discovery: 'found' | 'missing' | 'invalid';
  metadataHealth: 'available' | 'degraded' | 'unavailable';
  protocolStatus: 'unknown' | 'delisted';
  protocolEvidence: null | { field: 'isDelisted'; receivedAtMs: number };
  applicationCapability: 'read_only';
  reasons: readonly string[];
  szDecimals: number | null;
  maxLeverage: number | null;
  marginTableId: number | null;
  marginMode: MarginMode;
  marginTable: null | {
    source: 'explicit' | 'implicit_id';
    tiers: readonly { lowerBound: string; maxLeverage: number }[];
  };
  collateralToken: number | null;
  collateral: null | { index: number; name: string; szDecimals: number; weiDecimals: number };
  raw: unknown;
}>;
