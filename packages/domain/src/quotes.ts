import Decimal from 'decimal.js';

export function bookMidAndSpread(bid: string, ask: string): { mid: string; spread: string } {
  return {
    mid: new Decimal(bid).plus(ask).div(2).toFixed(),
    spread: new Decimal(ask).minus(bid).toFixed(),
  };
}

/** Displayed cumulative depth, not a fill or slippage estimate. */
export function cumulativeDepth(levels: readonly { px: string; sz: string; n: number }[]) {
  let total = new Decimal(0);
  return levels.map((level) => {
    total = total.plus(level.sz);
    return { ...level, totalSz: total.toFixed() };
  });
}
