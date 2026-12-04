import { MarketRegistry, MarketRegistryStore } from '../markets/registry';
import { PublicInfoReader } from '../public-reader';
import { PublicResponseError } from '../schemas/public';
import {
  quoteCoinSchema,
  quoteIntervalSchema,
  decodeQuoteMessage,
  subscriptionKey,
  intervalMs,
  type QuoteCoin,
  type QuoteInterval,
  type QuoteSubscription,
} from './protocol';
import { PublicRequestScheduler, reconnectDelay, type PublicReader } from './scheduler';
import { createQuoteSocketFactory, type QuoteSocket, type QuoteSocketFactory } from './socket';
import { QuoteDataStore, dataAge, type ConnectionState } from './state';

export type SessionEvent = {
  type: string;
  atMs: number;
  generation: number;
  detail: Record<string, unknown>;
};
export type SessionOptions = {
  initialRegistry?: { registry: MarketRegistry; receivedAtMs: number };
  reader?: PublicReader;
  socketFactory?: QuoteSocketFactory;
  onEvent?: (event: SessionEvent) => void;
  random?: () => number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  connectTimeoutMs?: number;
  syncTimeoutMs?: number;
};

/** One logical public quote session; all async work belongs to a cancellable generation. */
export class QuoteSession {
  readonly #reader: PublicReader;
  readonly #ownedScheduler: PublicRequestScheduler | null;
  readonly #socketFactory: QuoteSocketFactory;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  readonly #listeners = new Set<() => void>();
  readonly #connectionStarts: number[] = [];
  #socket: QuoteSocket | null = null;
  #controller: AbortController | null = null;
  #registry: MarketRegistry | null = null;
  #registryStore: MarketRegistryStore | null = null;
  #metadataAt = 0;
  #store: QuoteDataStore | null = null;
  #selection: { coin: QuoteCoin; interval: QuoteInterval } | null = null;
  #generation = 0;
  #state: ConnectionState = 'DISCONNECTED';
  #running = false;
  #visible = true;
  #disposed = false;
  #socketOpen = false;
  #desired: QuoteSubscription[] = [];
  #acked = new Set<string>();
  #baseline = new Set<string>();
  #attempt = 0;
  #liveSince: number | null = null;
  #syncStarted = 0;
  #bookResyncAt = 0;
  #bookResyncPending = false;
  #pongDeadline: ReturnType<typeof setTimeout> | null = null;
  #lastPongAt: number | null = null;
  #error: string | null = null;
  #reconnects = 0;
  #ignored = 0;
  #invalidFrames = 0;
  #historyGap: {
    fromMs: number;
    toMs: number | null;
    candleWindowLimited: boolean;
    trades: 'recent_window_only';
  } | null = null;

  constructor(readonly options: SessionOptions = {}) {
    if (options.initialRegistry) {
      this.#registry = options.initialRegistry.registry;
      this.#registryStore = new MarketRegistryStore(this.#registry);
      this.#metadataAt = options.initialRegistry.receivedAtMs;
    }
    for (const value of [
      options.pingIntervalMs ?? 20_000,
      options.pongTimeoutMs ?? 10_000,
      options.connectTimeoutMs ?? 10_000,
      options.syncTimeoutMs ?? 30_000,
    ])
      if (!Number.isSafeInteger(value) || value < 1 || value > 300_000)
        throw new RangeError('Invalid connection timer.');
    this.#ownedScheduler = options.reader
      ? null
      : new PublicRequestScheduler(new PublicInfoReader());
    this.#reader = options.reader ?? this.#ownedScheduler!;
    this.#socketFactory = options.socketFactory ?? createQuoteSocketFactory();
  }
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #notify() {
    for (const listener of this.#listeners) listener();
  }
  #event(type: string, detail: Record<string, unknown> = {}) {
    this.options.onEvent?.({ type, detail, atMs: Date.now(), generation: this.#generation });
  }
  #setState(state: ConnectionState) {
    if (this.#state === state) return;
    this.#state = state;
    if (state === 'SYNCING') this.#syncStarted = Date.now();
    if (state === 'LIVE') this.#liveSince = Date.now();
    else this.#liveSince = null;
    this.#event('state', {
      state,
      coin: this.#selection?.coin,
      interval: this.#selection?.interval,
    });
    this.#notify();
  }
  #after(callback: () => void, delay: number) {
    const generation = this.#generation;
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      if (generation === this.#generation && this.#running && this.#visible) callback();
    }, delay);
    this.#timers.add(timer);
    return timer;
  }
  #clear(timer: ReturnType<typeof setTimeout> | null) {
    if (timer !== null) {
      clearTimeout(timer);
      this.#timers.delete(timer);
    }
  }
  #current(generation: number) {
    return this.#running && this.#visible && generation === this.#generation;
  }
  #cancel() {
    this.#generation++;
    this.#controller?.abort();
    this.#controller = null;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    this.#pongDeadline = null;
    this.#lastPongAt = null;
    if (this.#socketOpen)
      for (const subscription of this.#desired) {
        try {
          this.#socket?.send({ method: 'unsubscribe', subscription });
        } catch {
          /* Already closed. */
        }
      }
    this.#socket?.close();
    this.#socket = null;
    this.#socketOpen = false;
    this.#acked.clear();
    this.#desired = [];
    this.#baseline.clear();
    this.#bookResyncPending = false;
    this.#store?.resetConfirmation();
  }
  select(coin: QuoteCoin, interval: QuoteInterval = '1m') {
    if (this.#disposed) throw new Error('SESSION_DISPOSED');
    quoteCoinSchema.parse(coin);
    quoteIntervalSchema.parse(interval);
    if (this.#running && this.#selection?.coin === coin && this.#selection.interval === interval)
      return;
    this.#selection = { coin, interval };
    this.#running = true;
    this.#store = new QuoteDataStore(coin, interval);
    this.#historyGap = null;
    this.#event('selection', { coin, interval });
    if (this.#visible) this.#begin(false);
  }
  setVisible(visible: boolean) {
    if (this.#visible === visible || this.#disposed) return;
    this.#visible = visible;
    if (!visible) {
      this.#cancel();
      this.#setState('DISCONNECTED');
      this.#event('hidden');
    } else if (this.#running) this.#begin(true);
  }
  /** Local diagnostic interruption; no server action or reconnect loop is sent during the pause. */
  interruptFor(milliseconds: number) {
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > 60_000)
      throw new RangeError('Interruption must be 0..60000 ms.');
    if (this.#running && this.#visible) this.#fail('DIAGNOSTIC_DISCONNECT', milliseconds);
  }
  stop() {
    this.#running = false;
    this.#cancel();
    this.#setState('DISCONNECTED');
  }
  dispose() {
    this.stop();
    this.#disposed = true;
    this.#ownedScheduler?.dispose();
    this.#listeners.clear();
  }

  #begin(forceMetadata: boolean) {
    this.#cancel();
    this.#error = null;
    this.#setState('CONNECTING');
    const generation = this.#generation;
    const controller = new AbortController();
    this.#controller = controller;
    void this.#bootstrap(generation, controller.signal, forceMetadata).catch((error: unknown) => {
      if (this.#current(generation))
        this.#fail(
          error instanceof PublicResponseError
            ? 'METADATA_INVALID'
            : error instanceof Error
              ? error.message
              : 'BOOTSTRAP_FAILED',
        );
    });
  }
  async #bootstrap(generation: number, signal: AbortSignal, forceMetadata: boolean) {
    let registry = this.#registry;
    if (!registry || forceMetadata || Date.now() - this.#metadataAt >= 300_000) {
      const dexs = await this.#reader.request({ type: 'perpDexs' }, signal);
      const spot = await this.#reader.request({ type: 'spotMeta' }, signal);
      if (dexs.response.type !== 'perpDexs' || spot.response.type !== 'spotMeta')
        throw new Error('WRONG_METADATA_RESPONSE');
      const pair = dexs.response.data.some((row) => row?.value?.name === 'xyz')
        ? await this.#reader.request({ type: 'metaAndAssetCtxs', dex: 'xyz' }, signal)
        : null;
      if (pair && pair.response.type !== 'metaAndAssetCtxs')
        throw new Error('WRONG_METADATA_RESPONSE');
      registry = await MarketRegistry.create({
        perpDexs: dexs.response,
        spotMeta: spot.response,
        sources:
          pair?.response.type === 'metaAndAssetCtxs'
            ? [{ dex: 'xyz', response: pair.response, receivedAtMs: pair.receivedAtMs }]
            : [],
      });
      if (!this.#current(generation)) {
        this.#ignored++;
        return;
      }
      const revisionChanged =
        this.#registry !== null && this.#registry.revision !== registry.revision;
      this.#registry = registry;
      this.#metadataAt = Date.now();
      if (!this.#registryStore) this.#registryStore = new MarketRegistryStore(registry);
      const invalidation = this.#registryStore.replace(registry);
      if (revisionChanged && this.#selection)
        this.#store = new QuoteDataStore(this.#selection.coin, this.#selection.interval);
      this.#event('metadata', {
        revision: registry.revision,
        revisionChanged,
        invalidated: invalidation.invalidatedMarketKeys,
      });
    }
    if (!this.#current(generation) || !this.#selection || !this.#store) {
      this.#ignored++;
      return;
    }
    const selection = this.#selection;
    const market = registry.get({ network: 'mainnet', dex: 'xyz', coin: selection.coin });
    if (!market || market.discovery !== 'found' || market.protocolStatus === 'delisted')
      throw new Error('MARKET_UNAVAILABLE');
    this.#store.seedRegistry(registry);
    const repairFrom = this.#store.prepareRebaseline();
    const candidates = registry
      .candidates()
      .filter((record) => record.discovery === 'found' && record.protocolStatus !== 'delisted');
    this.#desired = [
      ...candidates.map((record) => ({
        type: 'activeAssetCtx' as const,
        coin: quoteCoinSchema.parse(record.key.coin),
      })),
      { type: 'l2Book', coin: selection.coin },
      { type: 'trades', coin: selection.coin },
      { type: 'candle', coin: selection.coin, interval: selection.interval },
    ];
    const now = Date.now();
    const period = intervalMs[selection.interval];
    const previousBar = this.#store.candles().at(-1);
    const requestedStart = Math.min(
      previousBar ? previousBar.t - period : now - 120 * period,
      repairFrom ?? now,
    );
    const startTime = Math.max(0, now - 4998 * period, requestedStart);
    if (this.#historyGap) {
      this.#historyGap.candleWindowLimited = requestedStart < startTime;
    }
    this.#event('backfill', {
      startTime,
      endTime: now,
      interval: selection.interval,
      bounded: requestedStart < startTime,
      trades: 'recent_window_only',
    });
    this.#baseline = new Set(['l2Book', 'recentTrades', 'candleSnapshot']);
    const requests = [
      { type: 'l2Book', coin: selection.coin },
      { type: 'recentTrades', coin: selection.coin },
      {
        type: 'candleSnapshot',
        req: { coin: selection.coin, interval: selection.interval, startTime, endTime: now },
      },
    ] as const;
    for (const request of requests)
      void this.#reader
        .request(request, signal)
        .then((snapshot) => {
          if (!this.#current(generation)) {
            this.#ignored++;
            return;
          }
          switch (snapshot.response.type) {
            case 'l2Book':
              this.#store!.applyBook(snapshot.response.data, snapshot.receivedAtMs, 'http');
              break;
            case 'recentTrades':
              this.#store!.applyTrades(snapshot.response.data, snapshot.receivedAtMs, 'http');
              break;
            case 'candleSnapshot':
              this.#store!.applyCandles(snapshot.response.data, snapshot.receivedAtMs, 'http');
              break;
            default:
              throw new Error('WRONG_BASELINE_RESPONSE');
          }
          this.#baseline.delete(request.type);
          this.#updateLive();
          this.#notify();
        })
        .catch((error: unknown) => {
          if (this.#current(generation))
            this.#fail(error instanceof Error ? error.message : 'BASELINE_FAILED');
        });
    this.#open(generation);
    this.#tick(generation);
  }
  #open(generation: number) {
    while (
      this.#connectionStarts[0] !== undefined &&
      this.#connectionStarts[0] <= Date.now() - 60_000
    )
      this.#connectionStarts.shift();
    if (this.#connectionStarts.length >= 20) {
      this.#after(
        () => this.#open(generation),
        Math.max(1, this.#connectionStarts[0]! + 60_001 - Date.now()),
      );
      return;
    }
    this.#connectionStarts.push(Date.now());
    const connectTimer = this.#after(
      () => this.#fail('CONNECT_TIMEOUT'),
      this.options.connectTimeoutMs ?? 10_000,
    );
    this.#socket = this.#socketFactory({
      open: () => {
        if (!this.#current(generation)) return;
        this.#socketOpen = true;
        this.#clear(connectTimer);
        this.#setState('SYNCING');
        try {
          for (const subscription of this.#desired)
            this.#socket!.send({ method: 'subscribe', subscription });
          this.#schedulePing(generation);
        } catch {
          this.#fail('SUBSCRIBE_SEND_FAILED');
        }
      },
      close: () => {
        if (this.#current(generation)) this.#fail('SOCKET_CLOSED');
      },
      error: () => {
        if (this.#current(generation)) this.#fail('SOCKET_ERROR');
      },
      message: (raw) => {
        if (!this.#current(generation)) {
          this.#ignored++;
          return;
        }
        try {
          const message = decodeQuoteMessage(raw);
          switch (message.channel) {
            case 'pong':
              if (this.#pongDeadline !== null) {
                this.#clear(this.#pongDeadline);
                this.#pongDeadline = null;
                this.#lastPongAt = Date.now();
                this.#schedulePing(generation);
              }
              break;
            case 'subscriptionResponse':
              if (
                message.method === 'subscribe' &&
                this.#desired.some(
                  (item) => subscriptionKey(item) === subscriptionKey(message.subscription),
                )
              )
                this.#acked.add(subscriptionKey(message.subscription));
              break;
            case 'error':
              this.#fail('SUBSCRIPTION_REJECTED');
              return;
            case 'activeAssetCtx':
              if (
                this.#desired.some(
                  (item) => item.type === 'activeAssetCtx' && item.coin === message.coin,
                )
              )
                this.#store!.applyContext(message.coin, message.data, Date.now());
              else this.#ignored++;
              break;
            case 'l2Book':
              if (message.coin === this.#selection!.coin)
                this.#store!.applyBook(message.data, Date.now(), 'ws');
              else this.#ignored++;
              break;
            case 'trades':
              if (message.coin === this.#selection!.coin)
                this.#store!.applyTrades(message.data, Date.now(), 'ws');
              else this.#ignored++;
              break;
            case 'candle':
              if (
                message.coin === this.#selection!.coin &&
                message.interval === this.#selection!.interval
              )
                this.#store!.applyCandles(message.data, Date.now(), 'ws');
              else this.#ignored++;
              break;
            case 'empty':
              break;
          }
          this.#updateLive();
          this.#notify();
        } catch {
          this.#invalidFrames++;
          this.#event('invalid_frame');
          // No price, source clock or synchronization confirmation is updated on invalid input.
        }
      },
    });
  }
  #schedulePing(generation: number) {
    this.#after(() => {
      if (!this.#current(generation) || !this.#socketOpen) return;
      try {
        this.#socket!.send({ method: 'ping' });
        this.#pongDeadline = this.#after(
          () => this.#fail('PONG_TIMEOUT'),
          this.options.pongTimeoutMs ?? 10_000,
        );
      } catch {
        this.#fail('PING_FAILED');
      }
    }, this.options.pingIntervalMs ?? 20_000);
  }
  #updateLive() {
    if (!this.#socketOpen || !this.#store || !this.#registry) return;
    const ready =
      !this.#baseline.size &&
      this.#acked.size === this.#desired.length &&
      this.#store.canSync(this.#registry.candidates(), Date.now());
    if (ready && this.#historyGap?.toMs === null) this.#historyGap.toMs = Date.now();
    this.#setState(ready ? 'LIVE' : 'SYNCING');
  }
  #tick(generation: number) {
    if (!this.#current(generation)) return;
    const now = Date.now();
    this.#updateLive();
    // The page budget can legitimately queue HTTP baselines for a full minute.
    // Start the WS handoff deadline only after those bounded reads have finished.
    if (this.#baseline.size) this.#syncStarted = now;
    if (this.#liveSince !== null && now - this.#liveSince >= 30_000) this.#attempt = 0;
    if (
      this.#state === 'SYNCING' &&
      now - this.#syncStarted > (this.options.syncTimeoutMs ?? 30_000)
    ) {
      this.#fail('SYNC_TIMEOUT');
      return;
    }
    if (now - this.#metadataAt >= 300_000) {
      this.#event('metadata_refresh');
      this.#begin(true);
      return;
    }
    if (!this.#baseline.size && this.#store && this.#socketOpen) {
      const staleContext = [...this.#store.contexts.values()].some(
        (entry) => (dataAge(entry.clock, now) ?? 0) > 15_000,
      );
      if (staleContext) {
        this.#fail('CONTEXT_REBASELINE_REQUIRED');
        return;
      }
      const bookAge = dataAge(this.#store.bookClock, now);
      if (
        bookAge !== null &&
        bookAge > 5000 &&
        !this.#bookResyncPending &&
        now - this.#bookResyncAt >= 15_000
      ) {
        this.#bookResyncAt = now;
        this.#bookResyncPending = true;
        this.#event('book_resync');
        void this.#reader
          .request({ type: 'l2Book', coin: this.#selection!.coin }, this.#controller!.signal)
          .then((snapshot) => {
            if (!this.#current(generation)) return;
            if (snapshot.response.type !== 'l2Book') throw new Error('WRONG_BOOK_RESPONSE');
            this.#store!.applyBook(snapshot.response.data, snapshot.receivedAtMs, 'http');
            this.#updateLive();
          })
          .catch(() => {
            if (this.#current(generation)) this.#event('book_resync_failed');
          })
          .finally(() => {
            if (this.#current(generation)) this.#bookResyncPending = false;
          });
      }
    }
    this.#notify();
    this.#after(() => this.#tick(generation), 1000);
  }
  #fail(reason: string, delay?: number) {
    if (!this.#running || !this.#visible) return;
    if (this.#historyGap?.toMs !== null)
      this.#historyGap = {
        fromMs: Date.now(),
        toMs: null,
        candleWindowLimited: false,
        trades: 'recent_window_only',
      };
    this.#cancel();
    this.#error = reason;
    this.#reconnects++;
    this.#setState('RECONNECTING');
    const wait =
      delay ??
      Math.max(
        ['MARKET_UNAVAILABLE', 'METADATA_INVALID', 'SUBSCRIPTION_REJECTED'].includes(reason)
          ? 30_000
          : 0,
        reconnectDelay(this.#attempt++, this.options.random),
      );
    this.#event('reconnect', { reason, delayMs: wait });
    this.#after(() => this.#begin(true), wait);
  }
  get registry() {
    return this.#registry;
  }
  getSnapshot() {
    return {
      network: 'mainnet' as const,
      capability: 'read_only' as const,
      connection: this.#state,
      generation: this.#generation,
      selection: this.#selection ? { ...this.#selection } : null,
      revision: this.#registry?.revision ?? null,
      metadataReceivedAtMs: this.#metadataAt || null,
      activeSubscriptions: this.#socketOpen ? this.#desired.length : 0,
      acknowledgedSubscriptions: this.#acked.size,
      pendingBaseline: [...this.#baseline],
      lastPongAtMs: this.#lastPongAt,
      error: this.#error,
      historyGap: this.#historyGap ? { ...this.#historyGap } : null,
      metrics: {
        reconnects: this.#reconnects,
        ignoredOld: this.#ignored,
        invalidFrames: this.#invalidFrames,
        ownedTimers: this.#timers.size,
        connectionAttemptsInLastMinute: this.#connectionStarts.filter(
          (at) => at > Date.now() - 60_000,
        ).length,
      },
      data: this.#store?.snapshot(this.#state, this.#registry?.candidates() ?? []) ?? null,
    };
  }
}
