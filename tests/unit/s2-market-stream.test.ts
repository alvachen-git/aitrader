import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RequestPriority } from '../../packages/execution-client/src/rate-budget';
import {
  TestnetMarketStream,
  TESTNET_MARKET_WS_URL,
  type MarketSnapshot,
} from '../../packages/execution-client/src/market-stream';
import {
  decodeMarketTrades,
  mergeMarketTrades,
  mergeMarketCandles,
} from '../../packages/execution-client/src/market-display';
import {
  type TestnetPublicTransport,
  publicRequestSchema,
} from '../../packages/execution-client/src/http';

class Socket extends EventTarget {
  readyState = 0;
  sent: { method: string; subscription?: { type: string; coin: string; interval?: string } }[] = [];
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  message(channel: string, data?: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ channel, data }) }));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  acknowledge() {
    for (const request of this.sent.filter((r) => r.method === 'subscribe'))
      this.message('subscriptionResponse', request);
  }
}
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
  n: 2,
};
const book = (time = Date.now(), coin = 'BTC') => ({
  coin,
  time,
  levels: [[{ px: '10', sz: '1', n: 1 }], [{ px: '11', sz: '2', n: 1 }]],
});
const context = (markPx = '10') => ({ markPx, prevDayPx: '9', dayNtlVlm: '100' });
const trade = {
  coin: 'BTC' as const,
  side: 'B' as const,
  px: '11',
  sz: '1',
  time: 3600100,
  tid: 7,
  hash: 'synthetic',
};
function setup() {
  let fail = false,
    held = false;
  const releases: (() => void)[] = [];
  const sockets: Socket[] = [],
    snapshots: MarketSnapshot[] = [];
  const request = vi.fn(
    async (input: unknown, signal?: AbortSignal, _priority?: RequestPriority) => {
      void _priority;
      const q = publicRequestSchema.parse(input),
        startedAtMs = Date.now();
      if (held) await new Promise<void>((resolve) => releases.push(resolve));
      signal?.throwIfAborted();
      if (fail) throw new Error('429');
      const data =
        q.type === 'metaAndAssetCtxs'
          ? [{ universe: [{ name: 'BTC' }] }, [context()]]
          : q.type === 'l2Book'
            ? book(startedAtMs)
            : q.type === 'recentTrades'
              ? []
              : [bar];
      return {
        network: 'testnet' as const,
        endpoint: 'https://api.hyperliquid-testnet.xyz/info',
        request: q,
        startedAtMs,
        receivedAtMs: Date.now(),
        data,
      };
    },
  );
  const stream = new TestnetMarketStream(
    'BTC',
    '1h',
    (s) => snapshots.push(s),
    { request } as Pick<TestnetPublicTransport, 'request'>,
    (url) => {
      expect(url).toBe(TESTNET_MARKET_WS_URL);
      const s = new Socket();
      sockets.push(s);
      return s as unknown as WebSocket;
    },
    () => 0.5,
    () => 0,
  );
  stream.start();
  sockets[0]!.open();
  const feed = () => {
    const s = sockets.at(-1)!;
    s.acknowledge();
    s.message('activeAssetCtx', { coin: 'BTC', ctx: context('12') });
    s.message('l2Book', book());
  };
  return {
    stream,
    sockets,
    request,
    snapshots,
    feed,
    latest: () => snapshots.at(-1)!,
    fail: () => {
      fail = true;
    },
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      releases.splice(0).forEach((r) => r());
    },
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(4000000);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it('requires validated baseline and actual quote/book frames, not subscription ack, to become LIVE', async () => {
  const h = setup();
  h.sockets[0]!.acknowledge();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest().phase).toBe('degraded');
  h.feed();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest()).toMatchObject({
    phase: 'live',
    quote: { markPx: '12' },
    bookStale: false,
    trades: [],
  });
  expect(h.sockets[0]!.sent).toHaveLength(4);
  expect(h.sockets[0]!.sent.every((r) => !('user' in r.subscription!))).toBe(true);
  h.stream.close();
});
it('rejects old book timestamps and regressive candle volume/count; accepts individual candle frames', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  h.sockets[0]!.message('l2Book', { ...book(3999999), levels: [[], []] });
  h.sockets[0]!.message('candle', { ...bar, n: 3, v: '3', c: '12' });
  h.sockets[0]!.message('candle', bar);
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest().book?.levels[0]).toHaveLength(1);
  expect(h.latest().candles[0]).toMatchObject({ n: 3, v: '3', c: '12' });
});
it('deduplicates trades by block time, coin, tid and bounds retention; no duplicate volume addition', () => {
  const rows = decodeMarketTrades([trade, trade], 'BTC', 4000000);
  expect(mergeMarketTrades([], rows)).toHaveLength(1);
  expect(mergeMarketTrades(rows, [{ ...trade, time: trade.time + 1 }])).toHaveLength(2);
  expect(
    mergeMarketTrades(
      [],
      Array.from({ length: 200 }, (_, i) => ({ ...trade, tid: i })),
    ),
  ).toHaveLength(100);
  expect(mergeMarketCandles([bar], [bar])).toEqual([bar]);
  expect(() => decodeMarketTrades([trade], 'xyz:NVDA', 4000000)).toThrow();
  expect(() => decodeMarketTrades([{ ...trade, time: 5000000 }], 'BTC', 4000000)).toThrow();
});
it('stale and one-sided books stay visible, sparse trades do not cause false disconnect', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  h.sockets[0]!.message('l2Book', { ...book(), levels: [book().levels[0], []] });
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest().phase).toBe('live');
  h.hold();
  await vi.advanceTimersByTimeAsync(6000);
  expect(h.latest().bookStale).toBe(true);
  expect(h.latest().book).not.toBeNull();
  expect(h.sockets).toHaveLength(1);
  h.release();
});

it('keeps real data fresh during 12-second depth push gaps without repeating history downloads', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  await vi.advanceTimersByTimeAsync(100);
  const start = h.snapshots.length;
  for (let second = 1; second <= 120; second++) {
    h.sockets[0]!.message('activeAssetCtx', { coin: 'BTC', ctx: context('12') });
    if (second % 12 === 0) h.sockets[0]!.message('l2Book', book());
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(h.snapshots.slice(start).every((s) => s.phase === 'live' && !s.bookStale)).toBe(true);
  const types = h.request.mock.calls.map(([q]) => (q as { type: string }).type);
  expect(types.filter((t) => t === 'candleSnapshot')).toHaveLength(1);
  expect(types.filter((t) => t === 'recentTrades')).toHaveLength(1);
  expect(types.filter((t) => t === 'metaAndAssetCtxs')).toHaveLength(1);
  expect(types.filter((t) => t === 'l2Book').length).toBeLessThanOrEqual(41);
  expect(h.sockets).toHaveLength(1);
  expect(h.latest().health.bookRefreshes).toBeGreaterThan(0);
  h.stream.close();
});

it('still marks a stale book stale if its targeted refresh fails, then recovers on the next push', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  h.fail();
  for (let i = 0; i < 8; i++) {
    h.sockets[0]!.message('activeAssetCtx', { coin: 'BTC', ctx: context() });
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(h.latest()).toMatchObject({
    phase: 'degraded',
    bookStale: true,
    health: { reason: 'book-stale' },
  });
  expect(h.latest().health.refreshFailures).toBeGreaterThan(0);
  h.feed();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest().phase).toBe('live');
  expect(
    h.request.mock.calls.filter(([q]) => (q as { type: string }).type === 'candleSnapshot'),
  ).toHaveLength(1);
  h.stream.close();
});

it('abandons a hung public book refresh and recovers with one bounded replacement, not a ten-second stall', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  let aborted = false;
  const afterBaseline = h.snapshots.length;
  h.request.mockImplementationOnce(async (_input, signal) => {
    await new Promise<never>((_resolve, reject) => {
      signal!.addEventListener(
        'abort',
        () => {
          aborted = true;
          reject(signal!.reason);
        },
        { once: true },
      );
    });
    throw new Error('unreachable');
  });
  for (let i = 0; i < 7; i++) {
    h.sockets[0]!.message('activeAssetCtx', { coin: 'BTC', ctx: context() });
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(aborted).toBe(true);
  expect(h.snapshots.slice(afterBaseline).every((s) => !s.bookStale)).toBe(true);
  expect(h.latest()).toMatchObject({
    phase: 'live',
    bookStale: false,
    health: { refreshFailures: 1 },
  });
  // Original baseline, hung refresh, replacement. No extra history download or socket.
  expect(
    h.request.mock.calls.filter(([q]) => (q as { type: string }).type === 'l2Book'),
  ).toHaveLength(3);
  expect(
    h.request.mock.calls.filter(([q]) => (q as { type: string }).type === 'candleSnapshot'),
  ).toHaveLength(1);
  expect(h.sockets).toHaveLength(1);
  h.stream.close();
});

it('reconnects a stalled book channel even while other channels and HTTP checks are healthy', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  for (let i = 0; i < 46; i++) {
    h.sockets[0]!.message('activeAssetCtx', { coin: 'BTC', ctx: context() });
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(h.latest().health.lastDisconnect).toBe('book-channel-stalled');
  await vi.advanceTimersByTimeAsync(1100);
  expect(h.sockets).toHaveLength(2);
  expect(h.latest().phase).not.toBe('live');
  h.sockets[1]!.open();
  h.feed();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest().phase).toBe('live');
  h.stream.close();
});

it('does not let a delayed targeted HTTP response overwrite a more recent stream book', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  h.hold();
  await vi.advanceTimersByTimeAsync(4100);
  h.feed();
  const newest = Date.now();
  h.release();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest().book?.time).toBe(newest);
  expect(h.latest().health.bookSource).toBe('stream');
  h.stream.close();
});

it('reconnects a stalled context channel instead of letting HTTP snapshots hide the stall', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  for (let i = 0; i < 46; i++) {
    h.sockets[0]!.message('l2Book', book());
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(h.latest().health.lastDisconnect).toBe('quote-channel-stalled');
  expect(h.latest().health.quoteRefreshes).toBeGreaterThan(0);
  h.stream.close();
});

it('aborts pending refreshes on pause and fences their late results from the resumed stream', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  h.hold();
  await vi.advanceTimersByTimeAsync(4100);
  h.stream.setPaused(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest()).toMatchObject({ phase: 'paused', health: { reason: 'paused' } });
  h.stream.setPaused(false);
  h.sockets.at(-1)!.open();
  await vi.advanceTimersByTimeAsync(20);
  h.feed();
  const latestBook = Date.now();
  h.release();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest()).toMatchObject({
    phase: 'live',
    book: { time: latestBook },
    quote: { markPx: '12' },
  });
  h.stream.close();
});
it('late HTTP quote and book cannot replace newer WS values during reconnect baseline', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  h.hold();
  h.sockets[0]!.close();
  await vi.advanceTimersByTimeAsync(1000);
  h.sockets[1]!.open();
  await vi.advanceTimersByTimeAsync(20);
  h.feed();
  await vi.advanceTimersByTimeAsync(100);
  h.release();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest().quote?.markPx).toBe('12');
  expect(h.latest().book?.time).toBeGreaterThan(4001000);
  expect(h.latest().phase).toBe('live');
  expect(h.latest().tradesGap).toBe(true);
});
it('rejects malformed/cross-market frames, aborts old generations, and resumes from hidden state', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  h.sockets[0]!.message('l2Book', book(Date.now(), 'xyz:NVDA'));
  await vi.advanceTimersByTimeAsync(1000);
  expect(h.sockets).toHaveLength(2);
  const old = h.sockets[0]!;
  h.stream.setPaused(true);
  await vi.advanceTimersByTimeAsync(100);
  old.message('activeAssetCtx', { coin: 'BTC', ctx: context('999') });
  expect(h.latest().phase).toBe('paused');
  h.stream.setPaused(false);
  h.sockets.at(-1)!.open();
  h.feed();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.latest().phase).toBe('live');
  const count = h.snapshots.length;
  h.stream.close();
  old.message('trades', [trade]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(h.snapshots).toHaveLength(count);
});
it('limits failed REST retries, keeps old data and never sends writes or wallet requests', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  h.feed();
  h.fail();
  await vi.advanceTimersByTimeAsync(60000);
  expect(h.latest().quote).not.toBeNull();
  expect(h.request.mock.calls.length).toBeLessThan(40);
  expect(h.request.mock.calls.every(([q]) => !('user' in (q as object)))).toBe(true);
  expect(
    h.sockets.flatMap((s) => s.sent).every((r) => ['subscribe', 'ping'].includes(r.method)),
  ).toBe(true);
});

it('reconnect baseline has foreground priority while routine background reads stay secondary', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.request.mock.calls.every((call) => call[2] === 'background')).toBe(true);
  h.feed();
  await vi.advanceTimersByTimeAsync(100);
  h.request.mockClear();
  h.sockets[0]!.close();
  await vi.advanceTimersByTimeAsync(1100);
  expect(h.request).toHaveBeenCalledTimes(4);
  expect(h.request.mock.calls.every((call) => call[2] === 'normal')).toBe(true);
  h.stream.close();
});
