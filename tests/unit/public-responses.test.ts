import { describe, expect, it, vi } from 'vitest';
import {
  decodePublicResponse,
  PublicInfoReader,
  PublicResponseError,
  ReadOnlyHttpTransport,
  type PublicInfoRequest,
} from '../../packages/hyperliquid-adapter/src';
import synthetic from '../fixtures/synthetic/market-registry.json';

const coin = 'xyz:NVDA';
const book = {
  coin,
  time: 1234,
  levels: [
    [{ px: '100.000000000000001', sz: '2', n: 1 }],
    [{ px: '100.000000000000002', sz: '3', n: 1 }],
  ],
};
const trade = { coin, side: 'A', px: '100.1', sz: '2', time: 1234, tid: 999, hash: 'test-only' };
const bar = {
  t: 0,
  T: 59999,
  s: coin,
  i: '1m',
  o: '100',
  h: '110',
  l: '90',
  c: '101',
  v: '0',
  n: 0,
};
const candleRequest = {
  type: 'candleSnapshot',
  req: { coin, interval: '1m', startTime: 0, endTime: 60000 },
} as const;

describe('public response schemas', () => {
  it.each(['garbage', '', '.'])(
    'degrades arbitrary invalid decimal text %j without throwing',
    (bad) => {
      const parsed = decodePublicResponse({ type: 'metaAndAssetCtxs', dex: 'xyz' }, [
        synthetic.xyz,
        Array.from({ length: 4 }, () => ({ ...synthetic.context, markPx: bad, funding: bad })),
      ]);
      if (parsed.type !== 'metaAndAssetCtxs') throw new Error('Wrong type');
      expect(parsed.data.contexts[1]?.values.markPx).toBeNull();
      expect(parsed.data.contexts[1]?.values.funding).toBeNull();
      expect(parsed.data.contexts[1]?.values.oraclePx).toBe('122.99');
      expect(parsed.data.contexts[1]?.issues.length).toBeGreaterThan(0);
    },
  );

  it('isolates an invalid decimal in a margin tier as a row issue', () => {
    const parsed = decodePublicResponse(
      { type: 'meta', dex: 'xyz' },
      {
        ...synthetic.xyz,
        marginTables: [[51, { marginTiers: [{ lowerBound: 'garbage', maxLeverage: 10 }] }]],
      },
    );
    if (parsed.type !== 'meta') throw new Error('Wrong type');
    expect(parsed.data.marginTables[0]?.value).toBeNull();
    expect(parsed.data.marginTables[0]?.issues.length).toBeGreaterThan(0);
  });
  it.each([
    ['l2Book', { ...book, levels: [[{ px: 'garbage', sz: '1', n: 1 }], []] }],
    ['l2Book', { ...book, coin: 'other:NVDA' }],
    ['l2Book', { ...book, time: '1234' }],
    ['l2Book', { ...book, levels: [[{ px: 'NaN', sz: '1', n: 1 }], []] }],
    ['l2Book', { ...book, levels: [[{ px: '100', sz: '-1', n: 1 }], []] }],
    ['l2Book', { ...book, levels: [[{ px: '100', sz: '0', n: 1 }], []] }],
    [
      'l2Book',
      { ...book, levels: [[{ px: '101', sz: '1', n: 1 }], [{ px: '100', sz: '1', n: 1 }]] },
    ],
    [
      'l2Book',
      {
        ...book,
        levels: [
          [
            { px: '100', sz: '1', n: 1 },
            { px: '100', sz: '1', n: 1 },
          ],
          [],
        ],
      },
    ],
    ['recentTrades', [{ ...trade, side: 'future' }]],
    ['recentTrades', [{ ...trade, coin: 'xyz:TSLA' }]],
    ['recentTrades', [{ ...trade, tid: Number.MAX_SAFE_INTEGER + 1 }]],
    ['recentTrades', [{ ...trade, px: 100 }]],
    ['recentTrades', [{ ...trade, px: '1e3' }]],
  ] as const)('rejects invalid %s response', (type, raw) => {
    expect(() => decodePublicResponse({ type, coin }, raw)).toThrow(PublicResponseError);
  });

  it.each([
    { ...bar, h: 'garbage' },
    { ...bar, s: 'other:NVDA' },
    { ...bar, i: '15m' },
    { ...bar, T: -1 },
    { ...bar, h: '95' },
    { ...bar, l: '105' },
    { ...bar, v: '-1' },
  ])('rejects wrong candle identity or invalid semantics %j', (raw) => {
    expect(() => decodePublicResponse(candleRequest, [raw])).toThrow(PublicResponseError);
  });

  it('preserves null book, empty trades/bars and one-sided books without invented values', () => {
    expect(decodePublicResponse({ type: 'l2Book', coin }, null).data).toBeNull();
    expect(
      decodePublicResponse({ type: 'l2Book', coin }, { ...book, levels: [[], []] }).data,
    ).toMatchObject({ levels: [[], []] });
    expect(
      decodePublicResponse({ type: 'l2Book', coin }, { ...book, levels: [book.levels[0], []] })
        .data,
    ).toMatchObject({ levels: [book.levels[0], []] });
    expect(decodePublicResponse({ type: 'recentTrades', coin }, []).data).toEqual([]);
    expect(decodePublicResponse(candleRequest, []).data).toEqual([]);
  });

  it('preserves decimals beyond Number precision and future payload fields', () => {
    expect(
      decodePublicResponse({ type: 'l2Book', coin }, { ...book, futureField: 'kept' }).data,
    ).toMatchObject({ levels: book.levels, futureField: 'kept' });
    expect(decodePublicResponse(candleRequest, [bar]).data).toEqual([bar]);
    expect(decodePublicResponse({ type: 'recentTrades', coin }, [trade, trade]).data).toHaveLength(
      2,
    ); // Deduplication is S1-03, not parsing.
  });

  it('does not derive market status from net deposit or an empty OI cap list', () => {
    const status = decodePublicResponse(
      { type: 'perpDexStatus', dex: 'xyz' },
      { totalNetDeposit: '-123.45' },
    );
    expect(status.data).toEqual({ totalNetDeposit: '-123.45' });
    expect(status.data).not.toHaveProperty('protocolStatus');
    expect(decodePublicResponse({ type: 'perpsAtOpenInterestCap', dex: 'xyz' }, []).data).toEqual(
      [],
    );
    expect(() =>
      decodePublicResponse({ type: 'perpsAtOpenInterestCap', dex: 'xyz' }, ['other:NVDA']),
    ).toThrow(PublicResponseError);
  });

  it('rejects malformed top-level envelopes but isolates malformed rows', () => {
    expect(() => decodePublicResponse({ type: 'meta', dex: 'xyz' }, {})).toThrow(
      PublicResponseError,
    );
    expect(() => decodePublicResponse({ type: 'perpDexs' }, {})).toThrow(PublicResponseError);
    const parsed = decodePublicResponse({ type: 'perpDexs' }, [null, 99, { name: 'xyz' }]);
    if (parsed.type !== 'perpDexs') throw new Error('Wrong type');
    expect(parsed.data).toHaveLength(3);
    expect(parsed.data[1]?.value).toBeNull();
    expect(parsed.data[2]?.value?.name).toBe('xyz');
  });
});

describe('PublicInfoReader integration', () => {
  it('returns missing candidates without querying an absent DEX', async () => {
    const responses = [[null], synthetic.spotMeta];
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify(responses.shift())));
    const reader = new PublicInfoReader(new ReadOnlyHttpTransport({ fetch: fetcher }));
    const registry = await reader.loadMarketRegistry();
    expect(
      registry
        .candidates()
        .every(
          (market) => market.discovery === 'missing' && market.reasons.includes('DEX_NOT_FOUND'),
        ),
    ).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('performs three guarded queries and pairs metadata/context from one response', async () => {
    const responses = [
      synthetic.perpDexs,
      synthetic.spotMeta,
      [synthetic.xyz, Array.from({ length: 4 }, () => synthetic.context)],
    ];
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify(responses.shift())));
    const reader = new PublicInfoReader(new ReadOnlyHttpTransport({ fetch: fetcher }));
    expect(fetcher).not.toHaveBeenCalled();
    const registry = await reader.loadMarketRegistry();
    expect(registry.resolveRoute('xyz', 'NVDA')?.assetId).toBe(120001);
    expect(fetcher.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['https://api.hyperliquid.xyz/info', { type: 'perpDexs' }],
      ['https://api.hyperliquid.xyz/info', { type: 'spotMeta' }],
      ['https://api.hyperliquid.xyz/info', { type: 'metaAndAssetCtxs', dex: 'xyz' }],
    ]);
  });

  it('refuses account reads and disallowed DEXs before transport invocation', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const reader = new PublicInfoReader(new ReadOnlyHttpTransport({ fetch: fetcher }));
    for (const input of [
      { type: 'userAbstraction', user: '0x' + '1'.repeat(40) },
      { type: 'meta', dex: 'other' },
      { type: 'order', orders: [] },
    ])
      await expect(reader.request(input as PublicInfoRequest)).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects bad HTTP data instead of publishing a partially trusted registry', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
    const reader = new PublicInfoReader(new ReadOnlyHttpTransport({ fetch: fetcher }));
    await expect(reader.loadMarketRegistry()).rejects.toBeInstanceOf(PublicResponseError);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps source time separate from receipt time and retains raw evidence', async () => {
    const raw = JSON.stringify(book);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(raw));
    const reader = new PublicInfoReader(new ReadOnlyHttpTransport({ fetch: fetcher }));
    expect(await reader.request({ type: 'l2Book', coin })).toMatchObject({
      network: 'mainnet',
      sourceEventAtMs: 1234,
      evidence: { rawText: raw },
    });
  });

  it('passes cancellation through and never retries transport failures', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('limit', { status: 429 }));
    const reader = new PublicInfoReader(new ReadOnlyHttpTransport({ fetch: fetcher }));
    await expect(reader.loadMarketRegistry()).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      status: 429,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(reader.loadMarketRegistry(AbortSignal.abort())).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
