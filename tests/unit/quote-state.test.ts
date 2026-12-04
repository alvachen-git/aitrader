import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { QuoteDataStore } from '../../packages/hyperliquid-adapter/src/quotes/state';
import { decodeQuoteMessage } from '../../packages/hyperliquid-adapter/src/quotes/protocol';
import { book, trade, candle, NOW, ctx } from '../helpers/quotes';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());
const store = () => new QuoteDataStore('xyz:NVDA', '1m');

describe('quote source ordering and clocks', () => {
  it('replaces the whole book, including deleted price levels', () => {
    const data = store();
    const first = book();
    first.levels[0]!.push({ px: '99', sz: '5', n: 1 });
    data.applyBook(first, NOW, 'ws');
    data.applyBook(book('xyz:NVDA', NOW + 1), NOW + 1, 'ws');
    expect(data.book?.levels[0]).toHaveLength(1);
    expect(data.snapshot('LIVE', [], NOW + 1).book).toMatchObject({
      mid: '100.5',
      spread: '1',
      estimateEligible: true,
    });
  });
  it('ignores old HTTP books and does not refresh the clock on duplicate time', () => {
    const data = store();
    data.applyBook(book(), NOW, 'ws');
    data.applyBook(book('xyz:NVDA', NOW - 1), NOW + 100, 'http');
    data.applyBook(book(), NOW + 5000, 'ws');
    expect(data.bookClock.receivedAtMs).toBe(NOW);
    expect(data.rejectedOld).toBe(1);
    expect(data.snapshot('LIVE', [], NOW + 5001).book).toMatchObject({
      health: 'stale',
      estimateEligible: false,
      spread: null,
      mid: null,
    });
  });
  it('never makes an already old server snapshot fresh because HTTP just arrived', () => {
    const data = store();
    data.applyBook(book('xyz:NVDA', NOW - 60_000), NOW, 'http');
    expect(data.snapshot('LIVE', [], NOW).book.health).toBe('stale');
  });
  it.each([{ levels: [[], []] }, { levels: [[{ px: '100', sz: '1', n: 1 }], []] }])(
    'keeps empty or one-sided books non-executable',
    ({ levels }) => {
      const data = store();
      data.applyBook(
        { ...book(), levels: levels as NonNullable<typeof data.book>['levels'] },
        NOW,
        'ws',
      );
      expect(data.snapshot('LIVE', [], NOW).book).toMatchObject({
        estimateEligible: false,
        mid: null,
        spread: null,
      });
    },
  );
  it('marks unavailable null books without overwriting an established WS snapshot', () => {
    const data = store();
    data.applyBook(null, NOW, 'http');
    expect(data.snapshot('SYNCING', [], NOW).book.health).toBe('unavailable');
    data.applyBook(book(), NOW, 'ws');
    data.applyBook(null, NOW + 1, 'http');
    expect(data.book?.coin).toBe('xyz:NVDA');
  });
  it('flags conflicting timestamps and future server clocks', () => {
    const data = store();
    data.applyBook(book(), NOW, 'ws');
    const other = book();
    other.levels[0]![0]!.sz = '9';
    data.applyBook(other, NOW, 'ws');
    expect(data.bookClock.error).toBe('CONFLICTING_BOOK_TIME');
    data.applyBook(book('xyz:NVDA', NOW + 60_001), NOW, 'ws');
    expect(data.bookClock.error).toBe('FUTURE_SOURCE_TIME');
  });
  it('deduplicates recent trades by time/coin/tid, retains Last and bounds memory', () => {
    const data = store();
    data.applyTrades([trade('xyz:NVDA', NOW, 2), trade('xyz:NVDA', NOW - 1, 1)], NOW, 'ws');
    data.applyTrades([trade('xyz:NVDA', NOW - 1, 1)], NOW + 1, 'http');
    expect(data.trades()).toHaveLength(2);
    expect(data.trades()[0]?.tid).toBe(2);
    expect(data.snapshot('LIVE', [], NOW + 5001).trades.lastAgeMs).toBe(5001);
    data.applyTrades(
      Array.from({ length: 1000 }, (_, i) => trade('xyz:NVDA', NOW - i, i + 100)),
      NOW,
      'http',
    );
    expect(data.trades()).toHaveLength(200);
  });
  it('never synthesizes Last from context or from an empty trade response', () => {
    const data = store();
    const message = decodeQuoteMessage(
      JSON.stringify({ channel: 'activeAssetCtx', data: { coin: 'xyz:NVDA', ctx } }),
    );
    if (message.channel !== 'activeAssetCtx') throw new Error('wrong fixture');
    data.applyContext(message.coin, message.data, NOW);
    data.applyTrades([], NOW, 'http');
    expect(data.snapshot('LIVE', [], NOW).trades.last).toBeNull();
    expect(data.contexts.get('xyz:NVDA')?.clock.sourceEventAtMs).toBeNull();
  });
  it('rejects cross-market data before mutation', () => {
    const data = store();
    expect(() => data.applyBook(book('xyz:TSLA'), NOW, 'ws')).toThrow('WRONG_MARKET');
    expect(() => data.applyTrades([trade('xyz:TSLA')], NOW, 'ws')).toThrow('WRONG_MARKET');
    expect(() => data.applyCandles([candle('xyz:NVDA', '1h')], NOW, 'ws')).toThrow(
      'WRONG_SUBSCRIPTION',
    );
  });
});

describe('candle reconciliation without a fictional update sequence', () => {
  it('deduplicates the same bucket and refuses old aggregates', () => {
    const data = store();
    const first = candle();
    const newer = { ...first, n: 2, v: '2', h: '101', c: '101' };
    data.applyCandles([newer], NOW, 'ws');
    data.applyCandles([first, newer], NOW + 100, 'http');
    expect(data.candles()).toEqual([newer]);
    expect(data.candleClock.receivedAtMs).toBe(NOW);
    expect(data.rejectedOld).toBe(1);
    expect(data.duplicates).toBe(1);
  });
  it('does not roll back the latest bucket when an older bucket arrives', () => {
    const data = store();
    const first = candle();
    const old = candle('xyz:NVDA', '1m', first.t - 60_000);
    data.applyCandles([first], NOW, 'ws');
    data.applyCandles([old], NOW, 'http');
    expect(data.candles().at(-1)).toEqual(first);
  });
  it('records ambiguity instead of guessing order from t/T or HTTP arrival', () => {
    const data = store();
    const first = { ...candle(), h: '101' };
    data.applyCandles([first], NOW, 'ws');
    data.applyCandles([{ ...first, c: '101' }], NOW + 1, 'http');
    expect(data.candles()[0]?.c).toBe('100');
    expect(data.candleClock.error).toBe('UNORDERED_CANDLE_UPDATE');
    expect(data.prepareRebaseline()).toBe(first.t);
    expect(data.candles()).toHaveLength(0);
    data.applyCandles([{ ...first, c: '101' }], NOW + 2, 'http');
    expect(data.candleClock.error).toBeNull();
    expect(data.candles()[0]?.c).toBe('101');
  });
  it('treats decimal formatting changes as duplicates, and bounds historical buckets', () => {
    const data = store();
    const first = candle();
    data.applyCandles([first], NOW, 'ws');
    data.applyCandles(
      [{ ...first, o: '100.0', h: '100.0', l: '100.0', c: '100.0', v: '1.0' }],
      NOW,
      'http',
    );
    expect(data.candleClock.error).toBeNull();
    data.applyCandles(
      Array.from({ length: 600 }, (_, i) => candle('xyz:NVDA', '1m', first.t - i * 60_000)),
      NOW,
      'http',
    );
    expect(data.candles()).toHaveLength(500);
  });
  it('reports missing/quiet buckets without inventing bars', () => {
    const data = store();
    const first = candle();
    data.applyCandles([first, candle('xyz:NVDA', '1m', first.t - 180_000)], NOW, 'http');
    expect(data.snapshot('LIVE', [], NOW).candles.noTradeOrMissingBuckets).toBe(true);
    expect(data.candles()).toHaveLength(2);
  });
});
