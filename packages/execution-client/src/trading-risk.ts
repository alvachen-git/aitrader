import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';
import {
  addExact,
  assertOpeningAccess,
  assertWriteAccess,
  assertTrialWindow,
  assertTrialNotional,
  compareExact,
  decimalSchema,
  multiplyExact,
  openOrderSchema,
  positiveDecimalSchema,
  safeUnsigned,
  unsignedDecimalSchema,
  validateDraft,
  type DraftInput,
} from '@stockperp/execution-domain';
import { TestnetAccountTransport } from './http';
import { ReadBatch } from './read-batch';
import { RateLimitWaitError } from './rate-budget';
import { TESTNET_CANDIDATES } from './registry';
import { readTradingFunds } from './trading-funds';
import type { TestnetMarket, TestnetRegistry } from './registry';
import type { TestnetPublicReader } from './reader';
import type { SigningBinding } from './wallet/types';
import {
  assertXyzOpening,
  conservativeFeeRate,
  decodeXyzOpening,
  type XyzOpening,
} from './xyz-opening';

export const positionSchema = z.looseObject({
  coin: z.string(),
  szi: decimalSchema,
  entryPx: positiveDecimalSchema.nullable(),
  unrealizedPnl: decimalSchema.nullish().catch(null),
  marginUsed: unsignedDecimalSchema.nullish().catch(null),
  liquidationPx: positiveDecimalSchema.nullish().catch(null),
  leverage: z.looseObject({ type: z.enum(['cross', 'isolated']), value: safeUnsigned.positive() }),
});
export const clearingSchema = z.looseObject({
  withdrawable: unsignedDecimalSchema,
  assetPositions: z.array(z.looseObject({ position: positionSchema })),
});
export const ordersSchema = z.array(openOrderSchema);
const activeSchema = z.looseObject({
  user: z.string(),
  coin: z.string(),
  markPx: positiveDecimalSchema,
  leverage: z.looseObject({ type: z.enum(['cross', 'isolated']), value: safeUnsigned.positive() }),
});
const feesSchema = z.looseObject({
  userCrossRate: unsignedDecimalSchema,
  userAddRate: decimalSchema,
});
export const MAX_ORDER_NOTIONAL = '100';
export type TradingPreview = Readonly<{
  market: TestnetMarket;
  draft: { side: 'buy' | 'sell'; price: string; quantity: string; reduceOnly: boolean; tif: 'Gtc' };
  account: string;
  walletId: string;
  expiresAt: number;
  notional: string;
  feeReserve: string;
  fundsRequired: string;
  funds: string;
  fundsAt: number;
  fundingPool: string;
  reservedFunds: string;
  mode: string;
  marginType: 'cross' | 'isolated';
  leverage: number;
  positionSize: string;
  xyz: XyzOpening | null;
}>;
export async function readTradeFacts(
  binding: SigningBinding,
  coin: string,
  draft: DraftInput,
  reader: TestnetPublicReader,
  signal: AbortSignal,
  batch: ReadBatch,
  includeOpenOrders = true,
) {
  signal.throwIfAborted();
  if (!binding.isCurrent()) throw new Error('SIGNING_CONTEXT_CHANGED');
  if (!(TESTNET_CANDIDATES as readonly string[]).includes(coin)) throw new Error('UNKNOWN_MARKET');
  const source = new TestnetAccountTransport(binding.account),
    user = binding.account,
    dex = coin.includes(':') ? 'xyz' : '';
  const [registry, rows, book, xyzSnapshots] = await Promise.all([
    reader.loadTradingRegistry(signal, batch),
    Promise.all(
      [
        { type: 'userAbstraction', user },
        { type: 'clearinghouseState', user, dex },
        { type: 'activeAssetData', user, coin },
        { type: 'userFees', user },
        { type: 'spotClearinghouseState', user },
        ...(includeOpenOrders ? [{ type: 'frontendOpenOrders', user, dex }] : []),
      ].map((request) =>
        batch.run(() => source.request(request, signal, 'normal', batch.onRateWait)),
      ),
    ),
    reader.readBookForCoin(coin, signal, batch).catch((error) => {
      signal.throwIfAborted();
      if (error instanceof RateLimitWaitError) throw error;
      if (!draft.reduceOnly) throw new Error('BOOK_UNAVAILABLE');
      return null;
    }),
    dex === 'xyz' && !draft.reduceOnly ? reader.readXyzSnapshots(signal, batch) : null,
  ]);
  signal.throwIfAborted();
  if (!binding.isCurrent()) throw new Error('SIGNING_CONTEXT_CHANGED');
  const market = registry.resolve({ network: EXECUTION_PROFILE.network, dex, coin });
  let xyz: XyzOpening | null = null;
  if (xyzSnapshots) {
    try {
      xyz = decodeXyzOpening(registry, market.reference, xyzSnapshots);
    } catch (error) {
      if (error instanceof Error && error.message === 'PREVIEW_CHANGED') throw error;
      throw new Error('XYZ_RULES_UNVERIFIED', { cause: error });
    }
  }
  return { registry, market, rows, book, xyz };
}
export type TradeFacts = Awaited<ReturnType<typeof readTradeFacts>>;
export async function previewTrade(
  binding: SigningBinding,
  registry: TestnetRegistry,
  market: TestnetMarket,
  draft: DraftInput,
  reader: TestnetPublicReader,
  signal: AbortSignal,
  facts?: TradeFacts,
): Promise<TradingPreview> {
  const data =
    facts ??
    (await readTradeFacts(
      binding,
      market.reference.key.coin,
      draft,
      reader,
      signal,
      new ReadBatch(signal),
    ));
  signal.throwIfAborted();
  if (!binding.isCurrent()) throw new Error('SIGNING_CONTEXT_CHANGED');
  if (data.market.reference.revision !== market.reference.revision)
    throw new Error('PREVIEW_CHANGED');
  const { rows, book, xyz } = data;
  const user = binding.account;
  const now = Date.now(),
    receivedAt = Math.min(...rows.map((r) => r.startedAtMs));
  const funding = readTradingFunds(rows[0]!.data, rows[1]!.data, rows[4]!.data, market.collateral),
    mode = funding.mode;
  const clearing = clearingSchema.parse(rows[1]!.data),
    active = activeSchema.parse(rows[2]!.data),
    fees = feesSchema.parse(rows[3]!.data),
    orders = rows[5] ? ordersSchema.parse(rows[5].data) : [];
  if (draft.reduceOnly && !rows[5]) throw new Error('REDUCE_ORDERS_UNVERIFIED');
  if (active.user.toLowerCase() !== user.toLowerCase() || active.coin !== market.reference.key.coin)
    throw new Error('ACCOUNT_SCOPE_MISMATCH');
  if (market.collateral.name !== 'USDC') throw new Error('COLLATERAL_UNSUPPORTED');
  const position = clearing.assetPositions.find(
    (p) => p.position.coin === market.reference.key.coin,
  )?.position;
  const scope = { network: EXECUTION_PROFILE.network, account: user, walletId: binding.walletId };
  const result = validateDraft(
    draft,
    {
      scope,
      market: {
        reference: market.reference,
        szDecimals: market.szDecimals,
        maxLeverage: market.maxLeverage,
        marginConstraint: market.marginConstraint,
        isDelisted: market.isDelisted,
        collateral: market.collateral.tokenId,
      },
      metadataReceivedAtMs: registry.receivedAtMs,
      generation: 0,
      book: book?.book
        ? {
            reference: market.reference,
            receivedAtMs: book.receivedAtMs,
            sourceAtMs: book.book.time,
            bid: book.book.levels[0][0]?.px ?? null,
            ask: book.book.levels[1][0]?.px ?? null,
          }
        : null,
      account: {
        scope,
        reference: market.reference,
        receivedAtMs: receivedAt,
        revision: String(receivedAt),
        mode,
        marginType: active.leverage.type,
        leverage: active.leverage.value,
        positionSize: position?.szi ?? '0',
      },
      // This marks the local policy path as available. XYZ public checks below
      // must also pass before a preview is returned; the exchange is authoritative.
      openingStatus: 'allowed',
    },
    now,
  );
  const issues = [
    ...result.errors,
    ...result.pending.filter((i) => i.code !== 'RISK_AND_FEES_UNVERIFIED'),
  ];
  if (issues.length || !result.preview) throw new Error(issues[0]?.code ?? 'INVALID_DRAFT');
  const p = result.preview;
  if (EXECUTION_PROFILE.trial) {
    assertWriteAccess(user);
    assertOpeningAccess(market.reference.key.coin, draft.reduceOnly);
    assertTrialWindow(now);
    assertTrialNotional(p.notional);
    if (p.crossing !== 'rests') throw new Error('TRIAL_REST_ONLY');
    const direction = compareExact(position?.szi ?? '0', '0');
    if ((direction > 0 && draft.side === 'sell') || (direction < 0 && draft.side === 'buy'))
      throw new Error('TRIAL_OPEN_ONLY');
  }
  if (
    (!draft.reduceOnly || EXECUTION_PROFILE.network === 'testnet') &&
    compareExact(p.notional, MAX_ORDER_NOTIONAL) > 0
  )
    throw new Error('ORDER_TEST_LIMIT');
  // Cover full mark notional even at 1x when a buy limit is below mark. This is a
  // local conservative bound, not the exchange's leverage-adjusted margin formula.
  // Apply the same bound to cross and isolated; never change either setting.
  signal.throwIfAborted();
  if (!binding.isCurrent()) throw new Error('SIGNING_CONTEXT_CHANGED');
  const conservativeMark =
    xyz && compareExact(xyz.mark, active.markPx) > 0 ? xyz.mark : active.markPx;
  const markNotional = multiplyExact(conservativeMark, p.quantity);
  const reserveNotional = compareExact(markNotional, p.notional) > 0 ? markNotional : p.notional;
  if (compareExact(fees.userCrossRate, '0.01') > 0) throw new Error('FEE_RATE_UNVERIFIED');
  const feeRate = conservativeFeeRate(market, fees.userCrossRate, fees.userAddRate);
  const feeReserve = multiplyExact(reserveNotional, feeRate);
  const fundsRequired = addExact(reserveNotional, feeReserve);
  const funds = funding.available;
  if (!draft.reduceOnly) {
    if (xyz) {
      assertXyzOpening(market, xyz, p.quantity, reserveNotional, Date.now());
      if (
        compareExact(p.price, multiplyExact(xyz.mark, '0.8')) < 0 ||
        compareExact(p.price, multiplyExact(xyz.mark, '1.2')) > 0
      )
        throw new Error('PRICE_TOO_FAR_FROM_MARK');
    }
    if (compareExact(fundsRequired, funds) > 0) throw new Error('INSUFFICIENT_TEST_FUNDS');
    const low = multiplyExact(active.markPx, '0.8'),
      high = multiplyExact(active.markPx, '1.2');
    if (compareExact(p.price, low) < 0 || compareExact(p.price, high) > 0)
      throw new Error('PRICE_TOO_FAR_FROM_MARK');
  } else if (orders.some((o) => o.coin === active.coin && o.reduceOnly === true)) {
    throw new Error('EXISTING_REDUCE_ORDER');
  }
  const expiresAt = Math.min(
    p.expiresAtMs,
    receivedAt + 15_000,
    xyz ? xyz.checkedAt + 15_000 : Infinity,
  );
  if (Date.now() >= expiresAt) throw new Error('PREVIEW_EXPIRED');
  return Object.freeze({
    market,
    draft: {
      side: p.side,
      price: p.price,
      quantity: p.quantity,
      reduceOnly: p.reduceOnly,
      tif: 'Gtc' as const,
    },
    account: user,
    walletId: binding.walletId,
    expiresAt,
    notional: p.notional,
    feeReserve,
    fundsRequired,
    funds,
    fundsAt: receivedAt,
    fundingPool: mode === 'unified' ? 'unified:USDC' : `standard:${market.reference.key.dex}:USDC`,
    reservedFunds: '0',
    mode,
    marginType: active.leverage.type,
    leverage: active.leverage.value,
    positionSize: position?.szi ?? '0',
    xyz,
  });
}
