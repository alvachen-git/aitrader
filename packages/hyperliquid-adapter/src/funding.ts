import type { MarketRecord } from '@stockperp/domain';

/** Reviewed 2026-11-30. Context funding is the current hourly fraction, not
 * the 8h formula's input. Do not divide it by 8 or reapply deployer multipliers.
 * Evidence and limits: docs/qa/s1-06/funding-contract.md.
 */
export function fundingTerms(market: MarketRecord | null) {
  const supported =
    market?.discovery === 'found' &&
    market.protocolStatus !== 'delisted' &&
    market.key.network === 'mainnet' &&
    market.key.dex === 'xyz' &&
    ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'].includes(market.key.coin);
  return {
    periodHours: supported ? 1 : null,
    source: 'https://docs.trade.xyz/perpetuals/mechanics/funding/',
  };
}
