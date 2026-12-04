import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';
import {
  addExact,
  compareExact,
  multiplyExact,
  positiveDecimalSchema,
  unsignedDecimalSchema,
  testnetCacheKey,
  type TestnetReference,
} from '@stockperp/execution-domain';
import type { TestnetMarket, TestnetRegistry, TestnetSnapshot } from './registry';

const coinSchema = z.string().regex(/^xyz:[^:]+$/);
const contextsSchema = z.array(
  z.looseObject({
    markPx: unsignedDecimalSchema,
    oraclePx: unsignedDecimalSchema,
    openInterest: unsignedDecimalSchema,
  }),
);
const limitsSchema = z.looseObject({
  totalOiCap: positiveDecimalSchema,
  oiSzCapPerPerp: positiveDecimalSchema,
  coinToOiCap: z.array(z.tuple([coinSchema, positiveDecimalSchema])),
});
export type XyzOpening = Readonly<{
  reference: TestnetReference;
  checkedAt: number;
  mark: string;
  oracle: string;
  openInterest: string;
  coinCap: string;
  sizeCap: string;
  dexOpenInterest: string;
  dexCap: string;
  atCap: boolean;
}>;

/** Fresh public checks, not an exchange guarantee or a claim about oracle source age. */
export function decodeXyzOpening(
  registry: TestnetRegistry,
  reference: TestnetReference,
  snapshots: readonly TestnetSnapshot[],
): XyzOpening {
  const market = registry.assertCurrent(reference);
  if (market.reference.key.dex !== 'xyz' || snapshots.length !== 3)
    throw new Error('XYZ_RULES_UNVERIFIED');
  function one(type: string) {
    const rows = snapshots.filter(
      (s) =>
        s.network === EXECUTION_PROFILE.network &&
        s.request.type === type &&
        'dex' in s.request &&
        s.request.dex === 'xyz',
    );
    if (rows.length !== 1) throw new Error('XYZ_RULES_UNVERIFIED');
    return rows[0]!;
  }
  const raw = z.tuple([z.unknown(), z.unknown()]).parse(one('metaAndAssetCtxs').data);
  const meta = registry.assertMetadata('xyz', raw[0]);
  const contexts = contextsSchema.parse(raw[1]);
  const limits = limitsSchema.parse(one('perpDexLimits').data);
  const atCap = z.array(coinSchema).parse(one('perpsAtOpenInterestCap').data);
  const names = meta.universe.map((a) => a.name);
  if (
    contexts.length !== names.length ||
    new Set(names).size !== names.length ||
    names.some((name) => !coinSchema.safeParse(name).success) ||
    new Set(atCap).size !== atCap.length ||
    atCap.some((name) => !names.includes(name)) ||
    new Set(limits.coinToOiCap.map(([name]) => name)).size !== limits.coinToOiCap.length
  )
    throw new Error('XYZ_RULES_UNVERIFIED');
  const index = names.indexOf(reference.key.coin);
  const ctx = contexts[index];
  const cap = limits.coinToOiCap.find(([name]) => name === reference.key.coin)?.[1];
  if (
    !ctx ||
    !cap ||
    !positiveDecimalSchema.safeParse(ctx.markPx).success ||
    !positiveDecimalSchema.safeParse(ctx.oraclePx).success
  )
    throw new Error('XYZ_RULES_UNVERIFIED');
  // Include every market in this DEX, not just the three enabled stock candidates.
  let total = '0';
  for (const c of contexts) {
    if (compareExact(c.openInterest, '0') > 0 && compareExact(c.markPx, '0') <= 0)
      throw new Error('XYZ_RULES_UNVERIFIED');
    total = addExact(total, multiplyExact(c.openInterest, c.markPx));
  }
  return Object.freeze({
    reference: market.reference,
    checkedAt: Math.min(...snapshots.map((s) => s.startedAtMs)),
    mark: ctx.markPx,
    oracle: ctx.oraclePx,
    openInterest: ctx.openInterest,
    coinCap: cap,
    sizeCap: limits.oiSzCapPerPerp,
    dexOpenInterest: total,
    dexCap: limits.totalOiCap,
    atCap: atCap.includes(reference.key.coin),
  });
}

export function assertXyzOpening(
  market: TestnetMarket,
  state: XyzOpening,
  quantity: string,
  reserveNotional: string,
  now: number,
) {
  if (testnetCacheKey(market.reference) !== testnetCacheKey(state.reference))
    throw new Error('PREVIEW_CHANGED');
  if (state.checkedAt > now || now - state.checkedAt > 15_000) throw new Error('XYZ_RULES_STALE');
  if (
    state.atCap ||
    compareExact(addExact(state.openInterest, quantity), state.sizeCap) > 0 ||
    compareExact(
      addExact(multiplyExact(state.openInterest, state.mark), reserveNotional),
      state.coinCap,
    ) > 0 ||
    compareExact(addExact(state.dexOpenInterest, reserveNotional), state.dexCap) > 0
  )
    throw new Error('XYZ_OPEN_INTEREST_CAP');
  if (
    compareExact(state.mark, multiplyExact(state.oracle, '0.8')) < 0 ||
    compareExact(state.mark, multiplyExact(state.oracle, '1.2')) > 0
  )
    throw new Error('XYZ_PRICE_DIVERGENCE');
}

/** Upper bound: use the official HIP-3 scale, without growth/referral/alignment discounts. */
export function conservativeFeeRate(market: TestnetMarket, taker: string, maker: string): string {
  let rate = maker.startsWith('-') || compareExact(taker, maker) >= 0 ? taker : maker;
  if (market.reference.key.dex === 'xyz') {
    const scale = market.deployerFeeScale;
    if (
      scale === null ||
      !unsignedDecimalSchema.safeParse(scale).success ||
      compareExact(scale, '3') > 0
    )
      throw new Error('FEE_RATE_UNVERIFIED');
    rate = multiplyExact(
      rate,
      compareExact(scale, '1') < 0 ? addExact(scale, '1') : multiplyExact(scale, '2'),
    );
  }
  if (compareExact(rate, '0.01') > 0) throw new Error('FEE_RATE_UNVERIFIED');
  return rate;
}
