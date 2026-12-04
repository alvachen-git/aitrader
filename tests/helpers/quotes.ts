import { vi } from 'vitest';
import {
  decodePublicResponse,
  type PublicInfoRequest,
} from '../../packages/hyperliquid-adapter/src/schemas/public';
import type { PublicSnapshot } from '../../packages/hyperliquid-adapter/src/public-reader';
import type { PublicReader } from '../../packages/hyperliquid-adapter/src/quotes/scheduler';
import type {
  QuoteSocketFactory,
  SocketHandlers,
} from '../../packages/hyperliquid-adapter/src/quotes/socket';
import {
  intervalMs,
  type Book,
  type QuoteCoin,
  type QuoteInterval,
  type QuoteSubscription,
} from '../../packages/hyperliquid-adapter/src/quotes/protocol';
import synthetic from '../fixtures/synthetic/market-registry.json';

export const NOW = 1_795_950_000_000;
export const ctx = synthetic.context;
export const book = (coin: QuoteCoin = 'xyz:NVDA', time = Date.now()): Book => ({
  coin,
  time,
  levels: [[{ px: '100', sz: '2', n: 1 }], [{ px: '101', sz: '3', n: 1 }]],
});
export const trade = (coin: QuoteCoin = 'xyz:NVDA', time = Date.now(), tid = 1) => ({
  coin,
  time,
  tid,
  px: '100.5',
  sz: '1',
  side: 'B' as const,
  hash: 'synthetic',
});
export function candle(
  coin: QuoteCoin = 'xyz:NVDA',
  interval: QuoteInterval = '1m',
  t = Math.floor(Date.now() / intervalMs[interval]) * intervalMs[interval],
) {
  return {
    t,
    T: t + intervalMs[interval] - 1,
    s: coin,
    i: interval,
    o: '100',
    h: '100',
    l: '100',
    c: '100',
    v: '1',
    n: 1,
  };
}
export function snapshot(request: PublicInfoRequest, raw: unknown): PublicSnapshot {
  return {
    network: 'mainnet',
    request,
    receivedAtMs: Date.now(),
    sourceEventAtMs: null,
    response: decodePublicResponse(request, raw),
    evidence: {
      request,
      endpoint: 'https://api.hyperliquid.xyz/info',
      status: 200,
      startedAtMs: Date.now(),
      receivedAtMs: Date.now(),
      rawText: JSON.stringify(raw),
      data: raw,
    },
  };
}
export function rawFor(request: PublicInfoRequest): unknown {
  switch (request.type) {
    case 'perpDexs':
      return synthetic.perpDexs;
    case 'spotMeta':
      return synthetic.spotMeta;
    case 'meta':
      return synthetic.xyz;
    case 'metaAndAssetCtxs':
      return [synthetic.xyz, Array.from({ length: 4 }, () => ctx)];
    case 'l2Book':
      return book(request.coin);
    case 'recentTrades':
      return [trade(request.coin)];
    case 'candleSnapshot':
      return [candle(request.req.coin, request.req.interval)];
    case 'perpDexStatus':
      return { totalNetDeposit: '100' };
    case 'perpsAtOpenInterestCap':
      return [];
  }
}
export function fakeReader() {
  return {
    request: vi.fn<PublicReader['request']>().mockImplementation(async (request, signal) => {
      signal?.throwIfAborted();
      return snapshot(request, rawFor(request));
    }),
  };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
export class FakeWire {
  readonly sent: { method: string; subscription?: QuoteSubscription }[] = [];
  closed = false;
  constructor(readonly handlers: SocketHandlers) {}
  send(input: unknown) {
    this.sent.push(input as { method: string; subscription?: QuoteSubscription });
  }
  close() {
    this.closed = true;
  }
  open() {
    this.handlers.open();
  }
  emit(channel: string, data?: unknown) {
    this.handlers.message(JSON.stringify({ channel, data }));
  }
  ack() {
    for (const message of [...this.sent])
      if (message.method === 'subscribe') this.emit('subscriptionResponse', message);
  }
  seed(coin: QuoteCoin = 'xyz:NVDA') {
    this.ack();
    for (const value of ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'] as const)
      this.emit('activeAssetCtx', { coin: value, ctx });
    this.emit('l2Book', book(coin));
  }
}
export function fakeSockets() {
  const sockets: FakeWire[] = [];
  let created = deferred<FakeWire>();
  const factory: QuoteSocketFactory = (handlers) => {
    const wire = new FakeWire(handlers);
    sockets.push(wire);
    created.resolve(wire);
    created = deferred<FakeWire>();
    return wire;
  };
  const waitForSocket = () => {
    const current = sockets.at(-1);
    return current && !current.closed ? Promise.resolve(current) : created.promise;
  };
  return { sockets, factory, waitForSocket, latest: () => sockets.at(-1)! };
}
/** WebCrypto digests are native promises, not fake timers. */
export async function flush() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
