import Decimal from 'decimal.js';

// Local precision avoids changing other modules. Sources are capped at 256 chars,
// inputs at 64; products/sums are exact within these bounds. Only ratios round.
const D = Decimal.clone({ precision: 1024, rounding: Decimal.ROUND_HALF_UP });
const plain = /^\d+(?:\.\d+)?$/;
function positive(value: string, max = 64): Decimal | null {
  if (typeof value !== 'string' || value.length > max || !plain.test(value)) return null;
  const n = new D(value);
  return n.isPositive() && !n.isZero() ? n : null;
}
function knownDecimals(value: number | null): value is number {
  return value !== null && Number.isInteger(value) && value >= 0 && value <= 6;
}
export function validatePerpSize(value: string, szDecimals: number | null) {
  if (!knownDecimals(szDecimals)) return 'rules_unavailable' as const;
  const n = positive(value);
  if (!n) return 'invalid_size' as const;
  return n.decimalPlaces() > szDecimals ? ('size_precision' as const) : null;
}
/** Order-price precision utility; an observation VWAP is not an order price. */
export function validatePerpPrice(value: string, szDecimals: number | null) {
  if (!knownDecimals(szDecimals)) return 'rules_unavailable' as const;
  const n = positive(value);
  if (!n) return 'invalid_price' as const;
  if (n.isInteger()) return null;
  return n.sd() > 5 || n.decimalPlaces() > 6 - szDecimals ? ('price_precision' as const) : null;
}
export type DepthLevel = Readonly<{ px: string; sz: string }>;
export type ObservationReason =
  | 'rules_unavailable'
  | 'invalid_size'
  | 'size_precision'
  | 'no_book'
  | 'empty_book'
  | 'one_sided'
  | 'invalid_book'
  | 'stale_book'
  | 'syncing'
  | 'invalid_notional'
  | 'missing_rate'
  | 'period_unconfirmed'
  | 'stale_rate';
type Blocked = { status: 'unavailable'; reason: ObservationReason };
const blocked = (reason: ObservationReason): Blocked => ({ status: 'unavailable', reason });
const ratio = (n: Decimal) => n.toDecimalPlaces(18).toFixed();
function validLevels(levels: readonly DepthLevel[], side: 'buy' | 'sell') {
  return (
    levels.length <= 100 &&
    levels.every((row, i) => {
      const px = positive(row.px, 256),
        sz = positive(row.sz, 256);
      if (!px || !sz) return false;
      if (!i) return true;
      return side === 'buy' ? px.gt(levels[i - 1]!.px) : px.lt(levels[i - 1]!.px);
    })
  );
}
export function estimateDepth(input: {
  side: 'buy' | 'sell';
  size: string;
  szDecimals: number | null;
  book: { bids: readonly DepthLevel[]; asks: readonly DepthLevel[] } | null;
  fresh: boolean;
  synced: boolean;
}) {
  const sizeError = validatePerpSize(input.size, input.szDecimals);
  if (sizeError) return blocked(sizeError);
  if (!input.book) return blocked('no_book');
  const { bids, asks } = input.book;
  if (!bids.length && !asks.length) return blocked('empty_book');
  if (!bids.length || !asks.length) return blocked('one_sided');
  if (
    !validLevels(bids, 'sell') ||
    !validLevels(asks, 'buy') ||
    new D(bids[0]!.px).gte(asks[0]!.px)
  )
    return blocked('invalid_book');
  if (!input.fresh) return blocked('stale_book');
  if (!input.synced) return blocked('syncing');
  const requested = new D(input.size),
    levels = input.side === 'buy' ? asks : bids;
  let remaining = requested,
    notional = new D(0),
    available = new D(0),
    used = 0;
  for (const level of levels) {
    available = available.plus(level.sz);
    if (remaining.isZero()) continue;
    const taken = D.min(remaining, level.sz);
    notional = notional.plus(taken.times(level.px));
    remaining = remaining.minus(taken);
    used++;
  }
  const covered = requested.minus(remaining),
    vwap = notional.div(covered);
  const mid = new D(bids[0]!.px).plus(asks[0]!.px).div(2);
  return {
    status: remaining.isZero() ? ('complete' as const) : ('partial' as const),
    requested: requested.toFixed(),
    covered: covered.toFixed(),
    uncovered: remaining.toFixed(),
    available: available.toFixed(),
    usedLevels: used,
    notional: notional.toFixed(),
    coveragePercent: covered.div(requested).times(100).toDecimalPlaces(18, D.ROUND_DOWN).toFixed(),
    coveredVwap: ratio(vwap),
    fullVwap: remaining.isZero() ? ratio(vwap) : null,
    mid: mid.toFixed(),
    spread: new D(asks[0]!.px).minus(bids[0]!.px).toFixed(),
    // Signed price difference, not adverse slippage: sell below mid is negative.
    offsetBps: ratio(vwap.minus(mid).div(mid).times(10_000)),
  };
}
export function fundingRatePercent(rate: string | null): string | null {
  if (rate === null || rate.length > 256 || !/^-?\d+(?:\.\d+)?$/.test(rate)) return null;
  return new D(rate).times(100).toFixed();
}
export function estimateFunding(input: {
  position: 'long' | 'short';
  notional: string;
  rate: string | null;
  periodHours: number | null;
  fresh: boolean;
  synced: boolean;
}) {
  const notional = positive(input.notional);
  if (!notional) return blocked('invalid_notional');
  if (input.periodHours !== 1) return blocked('period_unconfirmed');
  const ratePercent = fundingRatePercent(input.rate);
  if (ratePercent === null) return blocked('missing_rate');
  if (!input.fresh) return blocked('stale_rate');
  if (!input.synced) return blocked('syncing');
  const cost = notional.times(input.rate!).times(input.position === 'long' ? 1 : -1);
  return {
    status: 'complete' as const,
    amount: cost.abs().toFixed(),
    cashFlow: cost.negated().toFixed(),
    ratePercent,
    direction: cost.isZero()
      ? ('zero' as const)
      : cost.gt(0)
        ? ('pay' as const)
        : ('receive' as const),
    periodHours: 1,
  };
}
