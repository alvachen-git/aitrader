import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  QuoteSession,
  type SessionOptions,
} from '../../packages/hyperliquid-adapter/src/quotes/session';
import {
  fakeReader,
  fakeSockets,
  flush,
  NOW,
  book,
  ctx,
  snapshot,
  deferred,
  rawFor,
} from '../helpers/quotes';
import type { PublicSnapshot } from '../../packages/hyperliquid-adapter/src/public-reader';
import synthetic from '../fixtures/synthetic/market-registry.json';

const sessions: QuoteSession[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  sessions.forEach((session) => session.dispose());
  sessions.length = 0;
  vi.useRealTimers();
});
function harness(options: SessionOptions = {}) {
  const reader = fakeReader();
  const wires = fakeSockets();
  const session = new QuoteSession({
    reader,
    socketFactory: wires.factory,
    random: () => 0.5,
    ...options,
  });
  sessions.push(session);
  return { session, reader, ...wires };
}
async function open(
  h: ReturnType<typeof harness>,
  coin: 'xyz:NVDA' | 'xyz:TSLA' | 'xyz:AMD' = 'xyz:NVDA',
) {
  for (let i = 0; i < 100 && (!h.sockets.length || h.latest().closed); i++) await flush();
  expect(h.latest()).toBeDefined();
  expect(h.latest().closed).toBe(false);
  h.latest().open();
  h.latest().seed(coin);
  await flush();
}

describe('generation-fenced quote session', () => {
  it('does not reconnect while an HTTP baseline waits beyond the WS sync deadline', async () => {
    const h = harness();
    const pending = deferred<PublicSnapshot>();
    h.reader.request.mockImplementation(async (request) =>
      request.type === 'recentTrades' ? pending.promise : snapshot(request, rawFor(request)),
    );
    h.session.select('xyz:NVDA');
    await open(h);
    for (let i = 0; i < 45; i++) {
      h.latest().seed();
      h.latest().emit('pong');
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(h.sockets).toHaveLength(1);
    expect(h.session.getSnapshot().connection).toBe('SYNCING');
    const request = { type: 'recentTrades', coin: 'xyz:NVDA' } as const;
    pending.resolve(snapshot(request, rawFor(request)));
    await flush();
    expect(h.session.getSnapshot().connection).toBe('LIVE');
    expect(h.session.getSnapshot().error).toBeNull();
  });
  it('does not subscribe or fetch a missing DEX and rate-limits rediscovery', async () => {
    const h = harness();
    h.reader.request.mockImplementation(async (request) =>
      snapshot(request, request.type === 'perpDexs' ? [null] : rawFor(request)),
    );
    h.session.select('xyz:NVDA');
    for (let i = 0; i < 100 && h.session.getSnapshot().connection !== 'RECONNECTING'; i++)
      await flush();
    expect(h.session.getSnapshot().error).toBe('MARKET_UNAVAILABLE');
    expect(h.sockets).toHaveLength(0);
    expect(h.reader.request.mock.calls.map(([request]) => request.type)).toEqual([
      'perpDexs',
      'spotMeta',
    ]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.reader.request).toHaveBeenCalledTimes(2);
  });
  it('rechecks rule revisions on reconnect and clears data that depended on the old revision', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    await open(h);
    const revision = h.session.getSnapshot().revision;
    const meta = structuredClone(synthetic.xyz);
    meta.universe[1]!.szDecimals = 2;
    h.reader.request.mockImplementation(async (request) =>
      snapshot(
        request,
        request.type === 'metaAndAssetCtxs'
          ? [meta, Array.from({ length: 4 }, () => ctx)]
          : rawFor(request),
      ),
    );
    h.session.interruptFor(0);
    await vi.advanceTimersByTimeAsync(0);
    await open(h);
    expect(h.session.getSnapshot().revision).not.toBe(revision);
    expect(
      h.session
        .getSnapshot()
        .data?.markets.find((market) => market.identity.key.coin === 'xyz:NVDA')?.identity
        .szDecimals,
    ).toBe(2);
  });

  it('refreshes five-minute metadata and resets backoff after sustained healthy recovery', async () => {
    const events: { type: string; detail: Record<string, unknown> }[] = [];
    const h = harness({ onEvent: (event) => events.push(event) });
    h.session.select('xyz:NVDA');
    await open(h);
    h.latest().handlers.close();
    await vi.advanceTimersByTimeAsync(1000);
    await open(h);
    for (let i = 0; i < 300; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      if (!h.latest().closed) {
        h.latest().emit('l2Book', book());
        h.latest().emit('pong');
        for (const coin of ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'])
          h.latest().emit('activeAssetCtx', { coin, ctx });
      }
    }
    await open(h);
    expect(
      h.reader.request.mock.calls.filter(([request]) => request.type === 'perpDexs'),
    ).toHaveLength(3);
    h.latest().handlers.close();
    expect(events.filter((event) => event.type === 'reconnect').at(-1)?.detail.delayMs).toBe(1000);
  });
  it('has no implicit I/O and only becomes LIVE after baseline, acks, book and all contexts', async () => {
    const h = harness();
    expect(h.reader.request).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    h.session.select('xyz:NVDA');
    await open(h);
    expect(h.session.getSnapshot()).toMatchObject({
      connection: 'LIVE',
      activeSubscriptions: 6,
      acknowledgedSubscriptions: 6,
      pendingBaseline: [],
    });
    h.session.select('xyz:NVDA');
    expect(h.sockets).toHaveLength(1);
    expect(h.latest().sent.filter((message) => message.method === 'subscribe')).toHaveLength(6);
  });
  it('does not mistake subscription acknowledgements for fresh data', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    for (let i = 0; i < 100 && !h.sockets.length; i++) await flush();
    h.latest().open();
    h.latest().ack();
    await flush();
    expect(h.session.getSnapshot().connection).toBe('SYNCING');
    h.latest().seed();
    expect(h.session.getSnapshot().connection).toBe('LIVE');
  });
  it('does not let late HTTP overwrite a newer WS book', async () => {
    const h = harness();
    const pending = deferred<PublicSnapshot>();
    h.reader.request.mockImplementation(async (request) =>
      request.type === 'l2Book' ? pending.promise : snapshot(request, rawFor(request)),
    );
    h.session.select('xyz:NVDA');
    await open(h);
    expect(h.session.getSnapshot().connection).toBe('SYNCING');
    pending.resolve(snapshot({ type: 'l2Book', coin: 'xyz:NVDA' }, book('xyz:NVDA', NOW - 1000)));
    await flush();
    expect(h.session.getSnapshot()).toMatchObject({
      connection: 'LIVE',
      data: { book: { data: { time: NOW }, clock: { origin: 'ws' } } },
    });
  });
  it('keeps LIVE when trades stop but the connection, book and contexts are healthy', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    await open(h);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(2000);
      h.latest().emit('l2Book', book());
    }
    expect(h.session.getSnapshot()).toMatchObject({
      connection: 'LIVE',
      data: { trades: { lastAgeMs: 6000 } },
    });
  });
  it('marks stale books, stops estimates and uses a rate-limited HTTP resync', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    await open(h);
    h.reader.request.mockImplementation(async (request) =>
      snapshot(request, request.type === 'l2Book' ? book('xyz:NVDA', NOW) : rawFor(request)),
    );
    await vi.advanceTimersByTimeAsync(6000);
    await flush();
    expect(h.session.getSnapshot()).toMatchObject({
      connection: 'SYNCING',
      data: { book: { health: 'stale', estimateEligible: false, mid: null, spread: null } },
    });
    expect(
      h.reader.request.mock.calls.filter(([request]) => request.type === 'l2Book'),
    ).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(
      h.reader.request.mock.calls.filter(([request]) => request.type === 'l2Book'),
    ).toHaveLength(2);
  });
  it('fences old connections even when a market changes A → B → A', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    await open(h);
    const oldA = h.latest();
    h.session.select('xyz:TSLA');
    expect(h.session.getSnapshot().data?.book.data).toBeNull();
    await open(h, 'xyz:TSLA');
    h.session.select('xyz:NVDA');
    await open(h);
    const current = h.session.getSnapshot();
    oldA.emit('activeAssetCtx', { coin: 'xyz:NVDA', ctx: { ...ctx, markPx: '999' } });
    oldA.emit('l2Book', { ...book(), time: NOW + 500 });
    oldA.handlers.close();
    expect(h.session.getSnapshot().connection).toBe('LIVE');
    expect(h.session.getSnapshot().data).toEqual(current.data);
    expect(h.session.getSnapshot().metrics.ignoredOld).toBeGreaterThanOrEqual(2);
    expect(oldA.closed).toBe(true);
  });
  it('survives twenty market/interval switches and releases subscriptions and timers', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    await open(h);
    for (let i = 0; i < 20; i++)
      h.session.select(i % 2 ? 'xyz:AMD' : 'xyz:TSLA', i % 2 ? '1h' : '15m');
    await vi.advanceTimersByTimeAsync(60_001);
    await open(h, 'xyz:AMD');
    expect(h.session.getSnapshot()).toMatchObject({
      connection: 'LIVE',
      selection: { coin: 'xyz:AMD', interval: '1h' },
      activeSubscriptions: 6,
      acknowledgedSubscriptions: 6,
    });
    expect(h.sockets.filter((wire) => !wire.closed)).toHaveLength(1);
    h.session.dispose();
    expect(h.sockets.every((wire) => wire.closed)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('cancels old HTTP work and ignores an old response even if a transport ignores abort', async () => {
    const h = harness();
    const pending = deferred<PublicSnapshot>();
    h.reader.request.mockImplementation(async (request) =>
      request.type === 'recentTrades' && request.coin === 'xyz:NVDA'
        ? pending.promise
        : snapshot(request, rawFor(request)),
    );
    h.session.select('xyz:NVDA');
    await open(h);
    const oldSignal = h.reader.request.mock.calls.find(
      ([request]) => request.type === 'recentTrades',
    )?.[1];
    h.session.select('xyz:TSLA');
    await open(h, 'xyz:TSLA');
    expect(oldSignal?.aborted).toBe(true);
    pending.resolve(
      snapshot(
        { type: 'recentTrades', coin: 'xyz:NVDA' },
        rawFor({ type: 'recentTrades', coin: 'xyz:NVDA' }),
      ),
    );
    await flush();
    expect(h.session.getSnapshot().data?.trades.last?.coin).toBe('xyz:TSLA');
  });
  it('waits through a thirty-second disconnect, refreshes registry and backfills before LIVE', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    await open(h);
    h.session.interruptFor(30_000);
    expect(h.session.getSnapshot().connection).toBe('RECONNECTING');
    const calls = h.reader.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.reader.request).toHaveBeenCalledTimes(calls);
    expect(h.latest().closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await open(h);
    expect(h.session.getSnapshot().connection).toBe('LIVE');
    expect(
      h.reader.request.mock.calls.filter(([request]) => request.type === 'perpDexs'),
    ).toHaveLength(2);
    expect(
      h.reader.request.mock.calls.filter(([request]) => request.type === 'candleSnapshot'),
    ).toHaveLength(2);
    expect(h.session.getSnapshot().historyGap?.trades).toBe('recent_window_only');
  });
  it('does not refresh quote clocks on pong and reconnects when pong is missing', async () => {
    const h = harness({ pingIntervalMs: 1000, pongTimeoutMs: 1000 });
    h.session.select('xyz:NVDA');
    await open(h);
    const before = h.session.getSnapshot().data?.book.clock;
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.latest().sent.at(-1)?.method).toBe('ping');
    h.latest().emit('pong');
    expect(h.session.getSnapshot().data?.book.clock).toEqual(before);
    expect(h.session.getSnapshot().lastPongAtMs).toBe(NOW + 1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.session.getSnapshot()).toMatchObject({
      connection: 'RECONNECTING',
      error: 'PONG_TIMEOUT',
    });
  });
  it('bounds connection handshake and subscription rejection retries', async () => {
    const h = harness({ connectTimeoutMs: 1000 });
    h.session.select('xyz:NVDA');
    for (let i = 0; i < 100 && !h.sockets.length; i++) await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.session.getSnapshot().error).toBe('CONNECT_TIMEOUT');
    await vi.advanceTimersByTimeAsync(1000);
    await open(h);
    h.latest().emit('error', 'rejected');
    const calls = h.reader.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.reader.request).toHaveBeenCalledTimes(calls);
    expect(h.session.getSnapshot().error).toBe('SUBSCRIPTION_REJECTED');
  });
  it('halts hidden-page traffic and fully rechecks metadata on foreground return', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    await open(h);
    h.session.setVisible(false);
    const count = h.reader.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(360_000);
    expect(h.reader.request).toHaveBeenCalledTimes(count);
    expect(vi.getTimerCount()).toBe(0);
    h.session.setVisible(true);
    await open(h);
    expect(h.session.getSnapshot().connection).toBe('LIVE');
    expect(
      h.reader.request.mock.calls.filter(([request]) => request.type === 'metaAndAssetCtxs'),
    ).toHaveLength(2);
  });
  it('ignores malformed frames without changing clocks or source values', async () => {
    const h = harness();
    h.session.select('xyz:NVDA');
    await open(h);
    const before = h.session.getSnapshot().data;
    h.latest().handlers.message('not-json');
    h.latest().emit('l2Book', { coin: 'xyz:NVDA', levels: 'bad' });
    expect(h.session.getSnapshot().data).toEqual(before);
    expect(h.session.getSnapshot().metrics.invalidFrames).toBe(2);
  });
});
