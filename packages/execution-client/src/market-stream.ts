import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { createBudgetedSocket } from './socket-budget';
import { z } from 'zod';
import { TestnetPublicTransport } from './http';
import type { RequestPriority } from './rate-budget';
import { decodeTestnetBook } from './public';
import { reserveDisplayReads } from './display-budget';
import {
  CANDLE_INTERVALS,
  DISPLAY_COINS,
  contextSchema,
  decodeDisplayCandles,
  decodeDisplayQuotes,
  decodeMarketTrades,
  mergeMarketCandles,
  mergeMarketTrades,
  type CandleInterval,
  type DisplayCandle,
  type DisplayCoin,
  type DisplayQuote,
  type MarketTrade,
} from './market-display';

export const TESTNET_MARKET_WS_URL = EXECUTION_PROFILE.wsUrl;
export type MarketHealth = Readonly<{
  reason:
    | 'live'
    | 'paused'
    | 'reconnecting'
    | 'subscriptions'
    | 'baseline'
    | 'stream-silent'
    | 'book-stale'
    | 'quote-stale';
  acknowledgements: number;
  bookWsAt: number | null;
  quoteWsAt: number | null;
  lastMessageAt: number | null;
  bookSource: 'stream' | 'snapshot' | null;
  reconnects: number;
  bookRefreshes: number;
  quoteRefreshes: number;
  refreshFailures: number;
  lastDisconnect: string | null;
}>;
export type MarketSnapshot = Readonly<{
  key: string;
  network: typeof EXECUTION_PROFILE.network;
  coin: DisplayCoin;
  interval: CandleInterval;
  phase: 'connecting' | 'live' | 'reconnecting' | 'degraded' | 'paused' | 'closed';
  quote: DisplayQuote | null;
  book: ReturnType<typeof decodeTestnetBook>;
  candles: DisplayCandle[];
  trades: MarketTrade[];
  quoteStale: boolean;
  bookStale: boolean;
  tradesGap: boolean;
  checkedAt: number | null;
  receivedAt: number | null;
  loading: boolean;
  failed: boolean;
  health: MarketHealth;
}>;
const channels = ['activeAssetCtx', 'l2Book', 'trades', 'candle'] as const;
const envelope = z.object({ channel: z.string(), data: z.unknown().optional() });
export function emptyMarket(coin: DisplayCoin, interval: CandleInterval): MarketSnapshot {
  return {
    key: coin + '/' + interval,
    network: EXECUTION_PROFILE.network,
    coin,
    interval,
    phase: 'connecting',
    quote: null,
    book: null,
    candles: [],
    trades: [],
    quoteStale: true,
    bookStale: true,
    tradesGap: false,
    checkedAt: null,
    receivedAt: null,
    loading: true,
    failed: false,
    health: {
      reason: 'subscriptions',
      acknowledgements: 0,
      bookWsAt: null,
      quoteWsAt: null,
      lastMessageAt: null,
      bookSource: null,
      reconnects: 0,
      bookRefreshes: 0,
      quoteRefreshes: 0,
      refreshFailures: 0,
      lastDisconnect: null,
    },
  };
}

/** Public data only. Each instance owns one immutable market/interval and one logical socket. */
export class TestnetMarketStream {
  private state: MarketSnapshot;
  private socket: WebSocket | null = null;
  private active = false;
  private paused = false;
  private epoch = 0;
  private attempt = 0;
  private startedAt = 0;
  private lastMessage = 0;
  private ack = new Set<string>();
  private seen = new Set<string>();
  private verified = false;
  private quoteWsAt = 0;
  private bookWsAt = 0;
  private refreshes = new Map<'book' | 'quote', AbortController>();
  private refreshAfter = { book: 0, quote: 0 };
  private refreshFailures = { book: 0, quote: 0 };
  private syncPriority: RequestPriority = 'background';
  private syncRunning = false;
  private syncPending = false;
  private abort: AbortController | null = null;
  private nextSync = 0;
  private syncFailures = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  constructor(
    private readonly coin: DisplayCoin,
    private readonly interval: CandleInterval,
    private readonly publish: (snapshot: MarketSnapshot) => void,
    private readonly transport: Pick<
      TestnetPublicTransport,
      'request'
    > = new TestnetPublicTransport(),
    private readonly createSocket: (url: string) => WebSocket = createBudgetedSocket,
    private readonly random: () => number = Math.random,
    private readonly reserve = reserveDisplayReads,
  ) {
    z.enum(DISPLAY_COINS).parse(coin);
    if (!(interval in CANDLE_INTERVALS)) throw new Error('INVALID_INTERVAL');
    this.state = emptyMarket(coin, interval);
  }
  start(priority: RequestPriority = 'background') {
    if (this.active) return;
    this.syncPriority = priority;
    this.active = true;
    this.connect();
    this.tickTimer = setInterval(() => this.tick(), 1000);
  }
  close() {
    this.active = false;
    this.teardown();
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.tickTimer = this.emitTimer = null;
  }
  setPaused(value: boolean) {
    if (!this.active || this.paused === value) return;
    this.paused = value;
    if (value) {
      this.teardown();
      this.update({
        phase: 'paused',
        tradesGap: true,
        health: { ...this.state.health, reason: 'paused' },
      });
    } else {
      this.syncPriority = 'normal';
      this.connect();
    }
  }
  private teardown() {
    this.epoch++;
    this.abort?.abort();
    for (const abort of this.refreshes.values()) abort.abort();
    const old = this.socket;
    this.socket = null;
    old?.close();
    this.ack.clear();
    this.seen.clear();
    this.verified = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
  private update(patch: Partial<MarketSnapshot>) {
    this.state = { ...this.state, ...patch };
    if (this.emitTimer || !this.active) return;
    // Coalesce burst frames; UI updates at most every 50ms, independent of execution updates.
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      if (this.active) this.publish(Object.freeze({ ...this.state }));
    }, 50);
  }
  private freshness() {
    const now = Date.now(),
      book = this.state.book,
      quote = this.state.quote;
    const bookStale = !book || now - book.time > 5000 || book.time > now + 5000;
    const quoteStale = !quote || now - quote.receivedAt > 15000;
    // Fresh HTTP snapshots cannot hide a silent streaming connection. A sparse book
    // is fine while the quote stream is active, but pong alone is not market data.
    const streamResponsive = now - Math.max(this.bookWsAt, this.quoteWsAt) < 5000;
    const live =
      this.ack.size === 4 &&
      this.seen.has('activeAssetCtx') &&
      this.seen.has('l2Book') &&
      this.verified &&
      streamResponsive &&
      !bookStale &&
      !quoteStale;
    const reason: MarketHealth['reason'] = this.paused
      ? 'paused'
      : this.reconnectTimer
        ? 'reconnecting'
        : this.ack.size < 4
          ? 'subscriptions'
          : !this.verified
            ? 'baseline'
            : !streamResponsive
              ? 'stream-silent'
              : bookStale
                ? 'book-stale'
                : quoteStale
                  ? 'quote-stale'
                  : live
                    ? 'live'
                    : 'subscriptions';
    this.update({
      bookStale,
      quoteStale,
      health: {
        ...this.state.health,
        reason,
        acknowledgements: this.ack.size,
        bookWsAt: this.bookWsAt || null,
        quoteWsAt: this.quoteWsAt || null,
        lastMessageAt: this.lastMessage || null,
      },
      phase: this.paused
        ? 'paused'
        : this.reconnectTimer
          ? 'reconnecting'
          : live
            ? 'live'
            : this.state.loading
              ? 'connecting'
              : 'degraded',
    });
    if (live) this.attempt = 0;
  }
  private connect() {
    if (!this.active || this.paused) return;
    if (this.attempt) this.syncPriority = 'normal';
    const epoch = ++this.epoch;
    this.startedAt = this.lastMessage = Date.now();
    this.bookWsAt = this.quoteWsAt = 0;
    this.refreshAfter = { book: 0, quote: 0 };
    this.refreshFailures = { book: 0, quote: 0 };
    this.ack.clear();
    this.seen.clear();
    this.verified = false;
    this.update({ phase: this.attempt ? 'reconnecting' : 'connecting' });
    try {
      const socket = this.createSocket(TESTNET_MARKET_WS_URL);
      this.socket = socket;
      const current = () =>
        this.active && !this.paused && this.epoch === epoch && this.socket === socket;
      socket.addEventListener('open', () => {
        if (!current()) return;
        try {
          for (const type of channels)
            socket.send(
              JSON.stringify({
                method: 'subscribe',
                subscription: {
                  type,
                  coin: this.coin,
                  ...(type === 'candle' ? { interval: this.interval } : {}),
                },
              }),
            );
        } catch {
          this.disconnect('subscribe-failed');
        }
      });
      socket.addEventListener('message', (event) => {
        if (current()) this.message(event.data);
      });
      socket.addEventListener('error', () => {
        if (current()) this.disconnect('socket-error');
      });
      socket.addEventListener('close', () => {
        if (current()) this.disconnect('socket-closed');
      });
    } catch {
      this.disconnect('connect-failed');
    }
    this.syncPending = true;
    void this.sync();
  }
  private disconnect(reason: string) {
    if (!this.active || this.paused) return;
    this.teardown();
    this.update({
      phase: 'reconnecting',
      tradesGap: true,
      health: {
        ...this.state.health,
        reason: 'reconnecting',
        reconnects: this.state.health.reconnects + 1,
        lastDisconnect: reason,
      },
    });
    const delay =
      Math.min(30000, 1000 * 2 ** Math.min(this.attempt++, 5)) * (0.8 + this.random() * 0.4);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
  private message(text: unknown) {
    try {
      if (typeof text !== 'string' || text.length > 1_000_000) throw new Error('INVALID_FRAME');
      const frame = envelope.parse(JSON.parse(text));
      const now = Date.now();
      if (frame.channel === 'pong') {
        this.lastMessage = now;
        return;
      }
      if (frame.channel === 'subscriptionResponse') {
        const data = z
          .object({
            method: z.literal('subscribe'),
            subscription: z.object({
              type: z.enum(channels),
              coin: z.literal(this.coin),
              interval: z.string().optional(),
            }),
          })
          .parse(frame.data);
        if (data.subscription.type === 'candle' && data.subscription.interval !== this.interval)
          throw new Error('WRONG_INTERVAL');
        this.ack.add(data.subscription.type);
      } else if (frame.channel === 'activeAssetCtx') {
        const data = z.object({ coin: z.literal(this.coin), ctx: contextSchema }).parse(frame.data);
        if (!Object.values(data.ctx).every((v) => Number.isFinite(Number(v))))
          throw new Error('INVALID_PRICE');
        this.quoteWsAt = now;
        this.update({ quote: { ...data.ctx, coin: this.coin, receivedAt: now }, receivedAt: now });
      } else if (frame.channel === 'l2Book') {
        this.bookWsAt = now;
        this.applyBook(frame.data, 'stream');
      } else if (frame.channel === 'trades') {
        this.update({
          trades: mergeMarketTrades(
            this.state.trades,
            decodeMarketTrades(frame.data, this.coin, now),
          ),
          receivedAt: now,
        });
      } else if (frame.channel === 'candle') {
        this.applyCandles(Array.isArray(frame.data) ? frame.data : [frame.data]);
      } else throw new Error('UNKNOWN_CHANNEL');
      this.lastMessage = now;
      this.seen.add(frame.channel);
      this.freshness();
    } catch {
      this.disconnect('invalid-frame');
    }
  }
  private applyBook(data: unknown, source: 'stream' | 'snapshot' = 'snapshot') {
    const book = decodeTestnetBook(data, this.coin);
    if (
      book &&
      book.time <= Date.now() + 5000 &&
      (!this.state.book || book.time >= this.state.book.time)
    )
      this.update({
        book,
        receivedAt: Date.now(),
        health: { ...this.state.health, bookSource: source },
      });
  }
  private applyCandles(data: unknown, requested?: { start: number; end: number }) {
    const end = Date.now(),
      start = Math.max(
        0,
        Math.floor(end / CANDLE_INTERVALS[this.interval]) * CANDLE_INTERVALS[this.interval] -
          CANDLE_INTERVALS[this.interval] * 179,
      );
    const rows = decodeDisplayCandles(
      data,
      this.coin,
      this.interval,
      requested?.start ?? start,
      requested?.end ?? end,
    );
    this.update({
      candles: mergeMarketCandles(this.state.candles, rows),
      checkedAt: end,
      receivedAt: end,
    });
  }
  private async sync() {
    if (!this.active || this.paused || this.syncRunning) return;
    const delay = this.reserve(4);
    if (delay) {
      this.nextSync = Date.now() + delay;
      this.syncPending = false;
      return;
    }
    this.syncRunning = true;
    this.syncPending = false;
    const priority = this.syncPriority;
    this.syncPriority = 'background';
    const epoch = this.epoch,
      abort = new AbortController();
    this.abort = abort;
    const end = Date.now(),
      start = Math.max(
        0,
        Math.floor(end / CANDLE_INTERVALS[this.interval]) * CANDLE_INTERVALS[this.interval] -
          CANDLE_INTERVALS[this.interval] * 179,
      );
    const current = () =>
      this.active && !this.paused && epoch === this.epoch && !abort.signal.aborted;
    const requests = [
      this.transport
        .request(
          { type: 'metaAndAssetCtxs', dex: this.coin.startsWith('xyz:') ? 'xyz' : '' },
          abort.signal,
          priority,
        )
        .then((s) => {
          if (!current()) return;
          const q = decodeDisplayQuotes(
            s.data,
            this.coin.startsWith('xyz:') ? 'xyz' : '',
            s.receivedAtMs,
          ).find((q) => q.coin === this.coin);
          if (!q) throw new Error('MISSING_CONTEXT');
          if (s.startedAtMs > this.quoteWsAt) this.update({ quote: q });
        }),
      this.transport
        .request({ type: 'l2Book', coin: this.coin }, abort.signal, priority)
        .then((s) => {
          if (current()) this.applyBook(s.data);
        }),
      this.transport
        .request(
          {
            type: 'candleSnapshot',
            req: { coin: this.coin, interval: this.interval, startTime: start, endTime: end },
          },
          abort.signal,
          priority,
        )
        .then((s) => {
          if (current()) this.applyCandles(s.data, { start, end });
        }),
      this.transport
        .request({ type: 'recentTrades', coin: this.coin }, abort.signal, priority)
        .then((s) => {
          if (current())
            this.update({
              trades: mergeMarketTrades(
                this.state.trades,
                decodeMarketTrades(s.data, this.coin, Date.now()),
              ),
            });
        }),
    ];
    try {
      const results = await Promise.allSettled(requests);
      if (!current()) return;
      this.verified = results.every((r) => r.status === 'fulfilled');
      this.syncFailures = this.verified ? 0 : this.syncFailures + 1;
      this.nextSync = Date.now() + Math.min(60000, 20000 * 2 ** Math.min(this.syncFailures, 2));
      this.update({ loading: false, failed: results[2]?.status === 'rejected' });
      this.freshness();
    } finally {
      this.syncRunning = false;
      if (this.abort === abort) this.abort = null;
      if (this.syncPending && this.active && !this.paused) void this.sync();
    }
  }
  /** Refresh only the ageing channel before its existing freshness deadline. Sparse depth
   * pushes must not trigger repeated history downloads or borrow the execution read budget.
   * HTTP never proves WS liveness; the separate channel watchdog below still reconnects. */
  private async refresh(channel: 'book' | 'quote') {
    if (
      !this.active ||
      this.paused ||
      this.syncRunning ||
      this.refreshes.has(channel) ||
      Date.now() < this.refreshAfter[channel]
    )
      return;
    const wait = this.reserve(1);
    if (wait) {
      this.refreshAfter[channel] = Date.now() + wait;
      return;
    }
    const epoch = this.epoch,
      abort = new AbortController();
    this.refreshes.set(channel, abort);
    // A ten-second generic read timeout outlives the five-second book freshness limit.
    // Bound only this replaceable public book refresh; execution/baseline reads retain
    // their own deadlines. Lifecycle cancellation must not count as a failed refresh.
    const deadline = new AbortController();
    const deadlineTimer =
      channel === 'book'
        ? setTimeout(
            () => deadline.abort(new DOMException('Book refresh timed out.', 'TimeoutError')),
            1000,
          )
        : null;
    const signal = AbortSignal.any([abort.signal, deadline.signal]);
    const current = () =>
      this.active && !this.paused && this.epoch === epoch && !abort.signal.aborted;
    const counter = channel === 'book' ? 'bookRefreshes' : 'quoteRefreshes';
    this.update({ health: { ...this.state.health, [counter]: this.state.health[counter] + 1 } });
    try {
      if (channel === 'book') {
        const result = await this.transport.request(
          { type: 'l2Book', coin: this.coin },
          signal,
          'background',
        );
        if (current() && !signal.aborted) this.applyBook(result.data);
      } else {
        const dex = this.coin.startsWith('xyz:') ? 'xyz' : '';
        const result = await this.transport.request(
          { type: 'metaAndAssetCtxs', dex },
          abort.signal,
          'background',
        );
        if (current()) {
          const quote = decodeDisplayQuotes(result.data, dex, result.receivedAtMs).find(
            (q) => q.coin === this.coin,
          );
          if (!quote) throw new Error('MISSING_CONTEXT');
          if (result.startedAtMs > this.quoteWsAt) this.update({ quote });
        }
      }
      if (current() && !signal.aborted) {
        this.refreshFailures[channel] = 0;
        // A valid but old/empty response must not create a tight retry loop.
        this.refreshAfter[channel] = Date.now() + 2000;
        this.freshness();
      }
    } catch {
      if (current()) {
        this.refreshAfter[channel] =
          Date.now() +
          Math.min(
            20000,
            (deadline.signal.aborted ? 1000 : 2000) *
              2 ** Math.min(this.refreshFailures[channel]++, 5),
          );
        this.update({
          health: { ...this.state.health, refreshFailures: this.state.health.refreshFailures + 1 },
        });
        this.freshness();
      }
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (this.refreshes.get(channel) === abort) this.refreshes.delete(channel);
    }
  }
  private tick() {
    if (!this.active || this.paused) return;
    const now = Date.now();
    if (
      this.socket &&
      ((this.ack.size < 4 && now - this.startedAt >= 10000) || now - this.lastMessage >= 45000)
    ) {
      this.disconnect(this.ack.size < 4 ? 'subscription-timeout' : 'connection-idle');
      return;
    }
    if (
      this.socket?.readyState === 1 &&
      this.ack.size === 4 &&
      (now - (this.bookWsAt || this.startedAt) >= 45000 ||
        now - (this.quoteWsAt || this.startedAt) >= 45000)
    ) {
      this.disconnect(
        now - (this.bookWsAt || this.startedAt) >= 45000
          ? 'book-channel-stalled'
          : 'quote-channel-stalled',
      );
      return;
    }
    if (this.socket?.readyState === 1 && now - this.lastMessage >= 15000) {
      try {
        this.socket.send(JSON.stringify({ method: 'ping' }));
      } catch {
        this.disconnect('ping-failed');
      }
    }
    this.freshness();
    if (!this.verified && now >= this.nextSync) void this.sync();
    if (this.verified) {
      // The watchdog ticks once a second. Starting at 3 s can actually dispatch near
      // 4 s, leaving no time for a bounded replacement before the 5 s stale boundary.
      // Leave scheduling/network headroom without changing that boundary or the budget.
      if (!this.state.book || now - this.state.book.time >= 2500) void this.refresh('book');
      if (!this.state.quote || now - this.state.quote.receivedAt >= 10000)
        void this.refresh('quote');
    }
  }
}
