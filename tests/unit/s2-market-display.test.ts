import { describe, expect, it } from 'vitest';
import {
  decodeDisplayQuotes,
  decodeDisplayCandles,
  publicRequestSchema,
} from '../../packages/execution-client/src';
const bar = {
  t: 3600000,
  T: 7199999,
  s: 'BTC',
  i: '1h',
  o: '10',
  h: '12',
  l: '9',
  c: '11',
  v: '2',
  n: 3,
};
describe('testnet chart display boundary', () => {
  it('preserves market identity, decimal strings and empty/sparse histories', () => {
    expect(decodeDisplayCandles([bar], 'BTC', '1h', 0, 7200000)).toEqual([bar]);
    expect(decodeDisplayCandles([], 'BTC', '1h', 0, 7200000)).toEqual([]);
    const later = { ...bar, t: 10800000, T: 14399999 };
    expect(decodeDisplayCandles([later, bar], 'BTC', '1h', 0, 14400000)).toEqual([bar, later]);
  });
  it.each([
    { s: 'xyz:NVDA' },
    { i: '4h' },
    { h: '8' },
    { c: '13' },
    { t: 3600001 },
    { T: 7000000 },
    { v: '-1' },
    { n: 1.5 },
    { t: 18000000, T: 21599999 },
  ])('rejects incorrect identity, OHLC, timestamps or volume %j', (patch) => {
    expect(() => decodeDisplayCandles([{ ...bar, ...patch }], 'BTC', '1h', 0, 7200000)).toThrow();
  });
  it('rejects duplicate bars rather than double-counting volume', () => {
    expect(() => decodeDisplayCandles([bar, bar], 'BTC', '1h', 0, 7200000)).toThrow(
      'INVALID_CANDLES',
    );
  });
  it('binds context by metadata and rejects ambiguous mappings', () => {
    const ctx = { markPx: '200', prevDayPx: '195', dayNtlVlm: '12345' };
    expect(decodeDisplayQuotes([{ universe: [{ name: 'xyz:NVDA' }] }, [ctx]], 'xyz', 100)).toEqual([
      { ...ctx, coin: 'xyz:NVDA', receivedAt: 100 },
    ]);
    expect(decodeDisplayQuotes([{ universe: [{ name: 'xyz:NVDA' }] }, [ctx]], '', 100)).toEqual([]);
    expect(() => decodeDisplayQuotes([{ universe: [{ name: 'BTC' }] }, []], '', 100)).toThrow();
    expect(() =>
      decodeDisplayQuotes([{ universe: [{ name: 'BTC' }, { name: 'BTC' }] }, [ctx, ctx]], '', 100),
    ).toThrow();
  });
  it('allows only bounded chart reads for approved markets and periods', () => {
    const req = {
      type: 'candleSnapshot',
      req: { coin: 'BTC', interval: '1h', startTime: 0, endTime: 7200000 },
    };
    expect(publicRequestSchema.safeParse(req).success).toBe(true);
    for (const patch of [
      { coin: 'ETH' },
      { interval: '1s' },
      { endTime: 0 },
      { endTime: 401 * 86400000 },
      { user: '0x' + 'a'.repeat(40) },
    ])
      expect(publicRequestSchema.safeParse({ ...req, req: { ...req.req, ...patch } }).success).toBe(
        false,
      );
    expect(publicRequestSchema.safeParse({ type: 'metaAndAssetCtxs', dex: '' }).success).toBe(true);
    expect(publicRequestSchema.safeParse({ type: 'order' }).success).toBe(false);
  });
});
