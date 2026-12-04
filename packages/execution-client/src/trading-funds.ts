import { z } from 'zod';
import {
  compareExact,
  safeUnsigned,
  subtractExact,
  unsignedDecimalSchema,
} from '@stockperp/execution-domain';

const perpFundsSchema = z.looseObject({ withdrawable: unsignedDecimalSchema });
const spotFundsSchema = z.looseObject({
  balances: z.array(
    z.looseObject({
      coin: z.string(),
      token: safeUnsigned,
      total: unsignedDecimalSchema,
      hold: unsignedDecimalSchema,
    }),
  ),
});
export type TradingFunds = Readonly<{
  mode: 'standard' | 'unified';
  source: 'perp' | 'spot';
  available: string;
  total: string | null;
  hold: string | null;
}>;

/** Conservative unencumbered USDC, not maximum leveraged buying power.
 * Unified balances/holds belong to spot; individual DEX balances are not meaningful.
 * https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes
 */
export function readTradingFunds(
  rawMode: unknown,
  rawPerp: unknown,
  rawSpot: unknown,
  collateral: { name: string; index: number },
): TradingFunds {
  if (collateral.name !== 'USDC') throw new Error('COLLATERAL_UNSUPPORTED');
  if (rawMode === 'disabled') {
    const perp = perpFundsSchema.safeParse(rawPerp);
    if (!perp.success) throw new Error('BALANCE_UNVERIFIED');
    return {
      mode: 'standard',
      source: 'perp',
      available: perp.data.withdrawable,
      total: null,
      hold: null,
    };
  }
  if (rawMode !== 'unifiedAccount') throw new Error('ACCOUNT_MODE_UNVERIFIED');
  const spot = spotFundsSchema.safeParse(rawSpot);
  if (!spot.success) throw new Error('BALANCE_UNVERIFIED');
  const balances = spot.data.balances.filter(
    (b) => b.coin === 'USDC' || b.token === collateral.index,
  );
  if (balances.length > 1) throw new Error('BALANCE_UNVERIFIED');
  const balance = balances[0];
  if (!balance) return { mode: 'unified', source: 'spot', available: '0', total: '0', hold: '0' };
  if (
    balance.coin !== 'USDC' ||
    balance.token !== collateral.index ||
    compareExact(balance.hold, balance.total) > 0
  )
    throw new Error('BALANCE_UNVERIFIED');
  return {
    mode: 'unified',
    source: 'spot',
    available: subtractExact(balance.total, balance.hold),
    total: balance.total,
    hold: balance.hold,
  };
}
