import { describe, expect, it } from 'vitest';
import {
  estimateDepth,
  estimateFunding,
  fundingRatePercent,
  validatePerpPrice,
  validatePerpSize,
} from '../../packages/domain/src';
import { MarketRegistry, fundingTerms } from '../../packages/hyperliquid-adapter/src';
import { rawFor, snapshot } from '../helpers/quotes';

const book = {
  bids: [
    { px: '99', sz: '1' },
    { px: '98', sz: '2' },
  ],
  asks: [
    { px: '101', sz: '1' },
    { px: '102', sz: '2' },
  ],
};
const depth = { side: 'buy' as const, size: '2', szDecimals: 3, book, fresh: true, synced: true };
const funding = {
  position: 'long' as const,
  notional: '10000',
  rate: '0.00001',
  periodHours: 1,
  fresh: true,
  synced: true,
};

describe('precision rules, with integer-price exception', () => {
  it.each([
    ['123456', 3, null],
    ['12345.6', 3, 'price_precision'],
    ['1234.5', 3, null],
    ['0.12345', 3, 'price_precision'],
    ['0.12345', 1, null],
    ['1.0000', 6, null],
    ['1.1', 6, 'price_precision'],
    ['0', 3, 'invalid_price'],
    ['-1', 3, 'invalid_price'],
    ['1e3', 3, 'invalid_price'],
  ])('%s with szDecimals %s -> %s', (value, decimals, expected) => {
    expect(validatePerpPrice(value as string, decimals as number)).toBe(expected);
  });
  it.each([
    ['0.001', 3, null],
    ['0.0001', 3, 'size_precision'],
    ['1.0000', 3, null],
    ['12', 0, null],
    ['12.1', 0, 'size_precision'],
    ['0', 3, 'invalid_size'],
    ['-1', 3, 'invalid_size'],
    ['1e3', 3, 'invalid_size'],
    ['1,000', 3, 'invalid_size'],
    ['NaN', 3, 'invalid_size'],
    ['Infinity', 3, 'invalid_size'],
    ['1', null, 'rules_unavailable'],
    ['1', 7, 'rules_unavailable'],
    ['1', -1, 'rules_unavailable'],
    ['1', 0.5, 'rules_unavailable'],
  ])('quantity %s with szDecimals %s -> %s', (value, decimals, expected) => {
    expect(validatePerpSize(value as string, decimals as number | null)).toBe(expected);
  });
  it('bounds user input without truncating it', () => {
    expect(validatePerpSize('1'.repeat(65), 0)).toBe('invalid_size');
    expect(validatePerpSize('1'.repeat(64), 0)).toBeNull();
  });
});

describe('visible depth observations', () => {
  it('buys asks and sells bids, with signed offsets against the same mid', () => {
    expect(estimateDepth(depth)).toMatchObject({
      status: 'complete',
      fullVwap: '101.5',
      notional: '203',
      mid: '100',
      spread: '2',
      offsetBps: '150',
      coveragePercent: '100',
      uncovered: '0',
      usedLevels: 2,
    });
    expect(estimateDepth({ ...depth, side: 'sell' })).toMatchObject({
      status: 'complete',
      fullVwap: '98.5',
      notional: '197',
      mid: '100',
      offsetBps: '-150',
    });
  });
  it('reports partial coverage without extrapolating a full-quantity price', () => {
    expect(estimateDepth({ ...depth, size: '5' })).toEqual({
      status: 'partial',
      requested: '5',
      covered: '3',
      uncovered: '2',
      available: '3',
      usedLevels: 2,
      notional: '305',
      coveragePercent: '60',
      coveredVwap: '101.666666666666666667',
      fullVwap: null,
      mid: '100',
      spread: '2',
      offsetBps: '166.666666666666666667',
    });
  });
  it('handles exact boundary, decimal sums and a partial final level', () => {
    const decimalBook = {
      bids: [{ px: '9', sz: '1' }],
      asks: [
        { px: '10', sz: '0.1' },
        { px: '11', sz: '0.2' },
      ],
    };
    expect(estimateDepth({ ...depth, book: decimalBook, size: '0.3' })).toMatchObject({
      status: 'complete',
      covered: '0.3',
      uncovered: '0',
      notional: '3.2',
    });
    expect(estimateDepth({ ...depth, book: decimalBook, size: '0.15' })).toMatchObject({
      status: 'complete',
      covered: '0.15',
      notional: '1.55',
    });
    expect(estimateDepth({ ...depth, size: '3' })).toMatchObject({
      status: 'complete',
      fullVwap: '101.666666666666666667',
    });
  });
  it('does not round a partial coverage percentage to 100', () => {
    expect(
      estimateDepth({
        ...depth,
        szDecimals: 0,
        size: '100000000000000000000',
        book: { bids: book.bids, asks: [{ px: '101', sz: '99999999999999999999' }] },
      }),
    ).toMatchObject({
      status: 'partial',
      coveragePercent: '99.999999999999999999',
      uncovered: '1',
      fullVwap: null,
    });
  });
  it.each([
    [{ fresh: false }, 'stale_book'],
    [{ synced: false }, 'syncing'],
    [{ book: null }, 'no_book'],
    [{ book: { bids: [], asks: [] } }, 'empty_book'],
    [{ book: { bids: book.bids, asks: [] } }, 'one_sided'],
    [{ book: { bids: [], asks: book.asks } }, 'one_sided'],
    [{ book: { bids: [...book.bids].reverse(), asks: book.asks } }, 'invalid_book'],
    [{ book: { bids: book.bids, asks: [...book.asks].reverse() } }, 'invalid_book'],
    [{ book: { bids: book.bids, asks: [{ px: '99', sz: '1' }] } }, 'invalid_book'],
    [{ book: { bids: book.bids, asks: [{ px: '101', sz: '0' }] } }, 'invalid_book'],
    [{ book: { bids: book.bids, asks: [{ px: 'NaN', sz: '1' }] } }, 'invalid_book'],
    [{ size: '0.0001' }, 'size_precision'],
    [{ szDecimals: null }, 'rules_unavailable'],
  ] as const)('clears all values when unavailable (%s)', (changes, reason) => {
    expect(estimateDepth({ ...depth, ...changes })).toEqual({ status: 'unavailable', reason });
  });
});

describe('conditional hourly funding', () => {
  it.each([
    ['long', '0.00001', 'pay', '-0.1'],
    ['short', '0.00001', 'receive', '0.1'],
    ['long', '-0.00001', 'receive', '0.1'],
    ['short', '-0.00001', 'pay', '-0.1'],
    ['long', '0', 'zero', '0'],
    ['short', '0', 'zero', '0'],
  ] as const)('%s at %s -> %s', (position, rate, direction, cashFlow) => {
    expect(estimateFunding({ ...funding, position, rate })).toMatchObject({
      status: 'complete',
      amount: rate === '0' ? '0' : '0.1',
      cashFlow,
      direction,
      periodHours: 1,
    });
  });
  it('keeps exact decimal amounts and applies the returned rate once', () => {
    expect(
      estimateFunding({ ...funding, notional: '123456.78', rate: '0.00000625' }),
    ).toMatchObject({ amount: '0.771604875', ratePercent: '0.000625' });
    expect(
      estimateFunding({ ...funding, notional: '0.000001', rate: '0.0000000000001' }),
    ).toMatchObject({ amount: '0.0000000000000000001' });
    expect(fundingRatePercent('-0.00001')).toBe('-0.001');
  });
  it.each([
    [{ rate: null }, 'missing_rate'],
    [{ rate: 'NaN' }, 'missing_rate'],
    [{ rate: '1e-5' }, 'missing_rate'],
    [{ rate: '' }, 'missing_rate'],
    [{ periodHours: null }, 'period_unconfirmed'],
    [{ periodHours: 8 }, 'period_unconfirmed'],
    [{ fresh: false }, 'stale_rate'],
    [{ synced: false }, 'syncing'],
    [{ notional: '0' }, 'invalid_notional'],
    [{ notional: '-1' }, 'invalid_notional'],
    [{ notional: '1,000' }, 'invalid_notional'],
  ])('clears all values when unavailable (%s)', (changes, reason) => {
    expect(estimateFunding({ ...funding, ...changes })).toEqual({ status: 'unavailable', reason });
  });
  it('limits verified terms to discovered mainnet XYZ candidates', async () => {
    const dexsRequest = { type: 'perpDexs' } as const,
      spotRequest = { type: 'spotMeta' } as const,
      ctxRequest = { type: 'metaAndAssetCtxs', dex: 'xyz' } as const;
    const registry = await MarketRegistry.create({
      perpDexs: snapshot(dexsRequest, rawFor(dexsRequest)).response as Parameters<
        typeof MarketRegistry.create
      >[0]['perpDexs'],
      spotMeta: snapshot(spotRequest, rawFor(spotRequest)).response as Parameters<
        typeof MarketRegistry.create
      >[0]['spotMeta'],
      sources: [
        {
          dex: 'xyz',
          receivedAtMs: Date.now(),
          response: snapshot(ctxRequest, rawFor(ctxRequest)).response as Parameters<
            typeof MarketRegistry.create
          >[0]['sources'][number]['response'],
        },
      ],
    });
    const market = registry.resolveRoute('xyz', 'NVDA')!;
    expect(fundingTerms(market).periodHours).toBe(1);
    expect(fundingTerms({ ...market, discovery: 'missing' }).periodHours).toBeNull();
    expect(fundingTerms({ ...market, protocolStatus: 'delisted' }).periodHours).toBeNull();
    expect(
      fundingTerms({ ...market, key: { ...market.key, dex: 'other' } }).periodHours,
    ).toBeNull();
    expect(fundingTerms(null).periodHours).toBeNull();
  });
});
