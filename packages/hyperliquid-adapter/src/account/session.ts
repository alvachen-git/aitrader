import type { AccountMode } from '@stockperp/domain';
import {
  accountAddress,
  parseAccountRequest,
  type AccountResponse,
  type AccountRequest,
} from './schema';
import type { AccountReader } from './reader';
import { S1ReadScheduler } from '../s1-reader';
import {
  decodeAccountMessage,
  matchesAccountSubscriptionAck,
  type AccountSubscription,
} from './protocol';
import {
  createAccountSocketFactory,
  type QuoteSocket,
  type QuoteSocketFactory,
} from '../quotes/socket';
import { quoteCoinSchema, type QuoteCoin } from '../quotes/protocol';
import { reconnectDelay } from '../quotes/backoff';
type Data<T extends AccountResponse['type']> = Extract<AccountResponse, { type: T }>['data'];
type Source<T> = {
  data: T | null;
  receivedAtMs: number | null;
  sourceEventAtMs: number | null;
  origin: 'http' | 'ws' | null;
  error: string | null;
  confirmed: boolean;
};
const empty = <T>(): Source<T> => ({
  data: null,
  receivedAtMs: null,
  sourceEventAtMs: null,
  origin: null,
  error: null,
  confirmed: false,
});
function emptySources() {
  return {
    mode: empty<Data<'userAbstraction'>>(),
    spot: empty<Data<'spotClearinghouseState'>>(),
    native: empty<Data<'clearinghouseState'>>(),
    xyz: empty<Data<'clearinghouseState'>>(),
    nativeOrders: empty<Data<'frontendOpenOrders' | 'openOrders'>>(),
    xyzOrders: empty<Data<'frontendOpenOrders' | 'openOrders'>>(),
    limits: empty<Data<'activeAssetData'>>(),
  };
}
export type AccountSourceKey = keyof ReturnType<typeof emptySources>;
function sourceError(error: unknown) {
  if (error && typeof error === 'object') {
    if ('status' in error && typeof error.status === 'number') return 'HTTP_' + error.status;
    if ('code' in error && error.code === 'INVALID_ACCOUNT_RESPONSE')
      return 'INVALID_ACCOUNT_RESPONSE';
    if ('name' in error && error.name === 'TimeoutError') return 'TIMEOUT';
  }
  return 'SOURCE_UNAVAILABLE';
}
function hasIssues(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const object = data as Record<string, unknown>;
  if (Array.isArray(object.issues) && object.issues.length) return true;
  return ['positions', 'orders', 'balances'].some(
    (key) =>
      Array.isArray(object[key]) &&
      object[key].some(
        (row: unknown) =>
          !!row &&
          typeof row === 'object' &&
          'issues' in row &&
          Array.isArray(row.issues) &&
          row.issues.length,
      ),
  );
}
function write<T>(
  source: Source<T>,
  data: T,
  at: number,
  origin: 'http' | 'ws',
  time: number | null = null,
) {
  if (time !== null && time > at + 60_000) {
    source.error = 'FUTURE_SOURCE_TIME';
    return;
  }
  if (time !== null && source.sourceEventAtMs !== null && time < source.sourceEventAtMs) return;
  Object.assign(source, {
    data,
    receivedAtMs: at,
    sourceEventAtMs: time,
    origin,
    error: null,
    confirmed: origin === 'ws',
  });
}

/** Address state stays in memory. Each HTTP→WS handoff has a fresh socket generation. */
export class AccountSession {
  readonly #owned: S1ReadScheduler | null;
  readonly #reader: AccountReader;
  readonly #factory: QuoteSocketFactory;
  readonly #listeners = new Set<() => void>();
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  readonly #starts: number[] = [];
  #sources = emptySources();
  #address: string | null = null;
  #coin: QuoteCoin = 'xyz:NVDA';
  #visible = true;
  #disposed = false;
  #generation = 0;
  #controller: AbortController | null = null;
  #socket: QuoteSocket | null = null;
  #open = false;
  #subscriptions: AccountSubscription[] = [];
  #acks = new Set<string>();
  #state: 'DISCONNECTED' | 'CONNECTING' | 'SYNCING' | 'LIVE' | 'DEGRADED' | 'RECONNECTING' =
    'DISCONNECTED';
  #error: string | null = null;
  #attempt = 0;
  #liveSince: number | null = null;
  #pong: ReturnType<typeof setTimeout> | null = null;
  #invalid = 0;
  #ignored = 0;
  #lastReconciledAt: number | null = null;
  constructor(
    readonly options: {
      reader?: AccountReader;
      socketFactory?: QuoteSocketFactory;
      random?: () => number;
      pollMs?: number;
    } = {},
  ) {
    if (
      options.pollMs !== undefined &&
      (!Number.isInteger(options.pollMs) || options.pollMs < 30_000)
    )
      throw new RangeError('Account polling must be at least 30 seconds.');
    this.#owned = options.reader ? null : new S1ReadScheduler();
    this.#reader = options.reader ?? this.#owned!.account;
    this.#factory = options.socketFactory ?? createAccountSocketFactory();
  }
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #notify() {
    for (const listener of this.#listeners) listener();
  }
  #current(generation: number) {
    return (
      !this.#disposed && this.#visible && this.#address !== null && this.#generation === generation
    );
  }
  #later(fn: () => void, delay: number) {
    const generation = this.#generation;
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      if (this.#current(generation)) fn();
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
  #cancel() {
    this.#generation++;
    this.#controller?.abort();
    this.#controller = null;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    this.#pong = null;
    if (this.#open)
      for (const subscription of this.#subscriptions) {
        try {
          this.#socket?.send({ method: 'unsubscribe', subscription });
        } catch {
          /* closed */
        }
      }
    this.#socket?.close();
    this.#socket = null;
    this.#open = false;
    this.#subscriptions = [];
    this.#acks.clear();
    for (const source of Object.values(this.#sources)) source.confirmed = false;
  }
  setAccount(address: string | null) {
    if (this.#disposed) return;
    const next = address === null ? null : accountAddress.parse(address);
    if (next === this.#address) return;
    this.#cancel();
    this.#address = next;
    this.#sources = emptySources();
    this.#lastReconciledAt = null;
    this.#error = null;
    this.#attempt = 0;
    this.#state = 'DISCONNECTED';
    this.#notify();
    if (next && this.#visible) this.refresh();
  }
  select(coin: QuoteCoin) {
    quoteCoinSchema.parse(coin);
    if (coin === this.#coin) return;
    this.#coin = coin;
    this.#sources.limits = empty();
    this.refresh();
    this.#notify();
  }
  setVisible(visible: boolean) {
    if (visible === this.#visible) return;
    this.#visible = visible;
    if (!visible) {
      this.#cancel();
      this.#state = 'DISCONNECTED';
      this.#notify();
    } else this.refresh();
  }
  refresh() {
    if (!this.#address || !this.#visible || this.#disposed) return;
    this.#cancel();
    this.#state = 'SYNCING';
    this.#error = null;
    this.#liveSince = null;
    const generation = this.#generation;
    this.#controller = new AbortController();
    this.#notify();
    void this.#baseline(generation, this.#address, this.#coin, this.#controller.signal).catch(
      () => {
        if (this.#current(generation)) this.#fail('BASELINE_FAILED');
      },
    );
  }
  async #read(
    request: AccountRequest,
    key: AccountSourceKey,
    generation: number,
    signal: AbortSignal,
  ) {
    try {
      const snapshot = await this.#reader.request(request, signal);
      if (!this.#current(generation)) {
        this.#ignored++;
        return;
      }
      if (
        JSON.stringify(parseAccountRequest(snapshot.request)) !==
          JSON.stringify(parseAccountRequest(request)) ||
        snapshot.response.type !== request.type
      )
        throw new Error('WRONG_ACCOUNT_RESPONSE');
      const response = snapshot.response,
        at = snapshot.receivedAtMs;
      switch (response.type) {
        case 'userAbstraction':
          if (this.#sources.mode.data && this.#sources.mode.data.raw !== response.data.raw)
            this.#sources = emptySources();
          write(this.#sources.mode, response.data, at, 'http');
          this.#sources.mode.confirmed = true;
          break;
        case 'spotClearinghouseState':
          write(this.#sources.spot, response.data, at, 'http');
          break;
        case 'clearinghouseState':
          write(
            key === 'xyz' ? this.#sources.xyz : this.#sources.native,
            response.data,
            at,
            'http',
            response.data.time,
          );
          break;
        case 'frontendOpenOrders':
        case 'openOrders':
          write(
            key === 'xyzOrders' ? this.#sources.xyzOrders : this.#sources.nativeOrders,
            response.data,
            at,
            'http',
          );
          break;
        case 'activeAssetData':
          write(this.#sources.limits, response.data, at, 'http');
          break;
      }
    } catch (error) {
      if (this.#current(generation)) this.#sources[key].error = sourceError(error);
    }
    if (this.#current(generation)) this.#notify();
  }
  async #baseline(generation: number, user: string, coin: QuoteCoin, signal: AbortSignal) {
    await this.#read({ type: 'userAbstraction', user }, 'mode', generation, signal);
    if (!this.#current(generation)) return;
    const reads: [AccountRequest, AccountSourceKey][] = [
      [{ type: 'spotClearinghouseState', user }, 'spot'],
      [{ type: 'clearinghouseState', user, dex: '' }, 'native'],
      [{ type: 'clearinghouseState', user, dex: 'xyz' }, 'xyz'],
      [{ type: 'frontendOpenOrders', user, dex: '' }, 'nativeOrders'],
      [{ type: 'frontendOpenOrders', user, dex: 'xyz' }, 'xyzOrders'],
      [{ type: 'activeAssetData', user, coin }, 'limits'],
    ];
    await Promise.all(reads.map(([request, key]) => this.#read(request, key, generation, signal)));
    if (!this.#current(generation)) return;
    this.#lastReconciledAt = Date.now();
    const mode = this.#sources.mode.error
      ? 'unknown'
      : (this.#sources.mode.data?.mode ?? 'unknown');
    this.#subscriptions = [
      { type: 'clearinghouseState', user, dex: '' },
      { type: 'clearinghouseState', user, dex: 'xyz' },
      { type: 'openOrders', user, dex: '' },
      { type: 'openOrders', user, dex: 'xyz' },
      { type: 'activeAssetData', user, coin },
      ...(['standard', 'unified', 'portfolio_margin'].includes(mode)
        ? [{ type: 'spotState' as const, user, isPortfolioMargin: mode === 'portfolio_margin' }]
        : []),
    ];
    this.#connect(generation);
    this.#later(() => this.refresh(), this.options.pollMs ?? 30_000);
    this.#tick();
  }
  #connect(generation: number) {
    while (this.#starts[0] !== undefined && this.#starts[0] <= Date.now() - 60_000)
      this.#starts.shift();
    if (this.#starts.length >= 20) {
      this.#later(
        () => this.#connect(generation),
        Math.max(1, this.#starts[0]! + 60_001 - Date.now()),
      );
      return;
    }
    this.#starts.push(Date.now());
    this.#state = 'CONNECTING';
    const handshake = this.#later(() => this.#fail('CONNECT_TIMEOUT'), 10_000);
    this.#socket = this.#factory({
      open: () => {
        if (!this.#current(generation)) return;
        this.#clear(handshake);
        this.#open = true;
        this.#state = 'SYNCING';
        try {
          for (const subscription of this.#subscriptions)
            this.#socket!.send({ method: 'subscribe', subscription });
          this.#ping();
        } catch {
          this.#fail('SUBSCRIBE_FAILED');
        }
        this.#notify();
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
          const message = decodeAccountMessage(raw);
          if (message.channel === 'pong') {
            if (this.#pong !== null) {
              this.#clear(this.#pong);
              this.#pong = null;
              this.#ping();
            }
            return;
          }
          if (message.channel === 'error') {
            this.#fail('SUBSCRIPTION_REJECTED');
            return;
          }
          if (message.channel === 'ack') {
            const requested = this.#subscriptions.find((s) =>
              matchesAccountSubscriptionAck(s, message.subscription),
            );
            if (message.method === 'subscribe' && requested)
              this.#acks.add(JSON.stringify(requested));
          } else {
            if (message.user !== this.#address) {
              this.#ignored++;
              return;
            }
            const now = Date.now();
            switch (message.channel) {
              case 'clearinghouseState':
                write(
                  message.dex === 'xyz' ? this.#sources.xyz : this.#sources.native,
                  message.data,
                  now,
                  'ws',
                  message.data.time,
                );
                break;
              case 'openOrders':
                write(
                  message.dex === 'xyz' ? this.#sources.xyzOrders : this.#sources.nativeOrders,
                  message.data,
                  now,
                  'ws',
                );
                break;
              case 'spotState':
                if (this.#subscriptions.some((s) => s.type === 'spotState'))
                  write(this.#sources.spot, message.data, now, 'ws');
                break;
              case 'activeAssetData':
                if (message.coin === this.#coin)
                  write(this.#sources.limits, message.data, now, 'ws');
                else this.#ignored++;
                break;
            }
          }
          this.#update();
          this.#notify();
        } catch {
          this.#invalid++;
          this.#error = 'INVALID_ACCOUNT_FRAME';
          this.#state = 'DEGRADED';
          this.#notify();
        }
      },
    });
  }
  #update() {
    if (!this.#open) return;
    const sources = Object.values(this.#sources);
    const now = Date.now();
    const unsupported = !['standard', 'unified'].includes(
      this.#sources.mode.error ? 'unknown' : (this.#sources.mode.data?.mode ?? 'unknown'),
    );
    const degraded =
      unsupported ||
      sources.some(
        (s) =>
          s.error ||
          hasIssues(s.data) ||
          (s.receivedAtMs !== null && now - s.receivedAtMs > 60_000) ||
          (s.sourceEventAtMs !== null && now - s.sourceEventAtMs > 60_000),
      );
    const ready =
      sources.every((s) => s.confirmed) && this.#acks.size === this.#subscriptions.length;
    const next = degraded || this.#error ? 'DEGRADED' : ready ? 'LIVE' : 'SYNCING';
    if (next === 'LIVE' && this.#state !== 'LIVE') this.#liveSince = now;
    if (next !== 'LIVE') this.#liveSince = null;
    this.#state = next;
  }
  #tick() {
    this.#update();
    if (this.#liveSince !== null && Date.now() - this.#liveSince >= 30_000) this.#attempt = 0;
    this.#notify();
    this.#later(() => this.#tick(), 1000);
  }
  #ping() {
    this.#later(() => {
      try {
        this.#socket!.send({ method: 'ping' });
        this.#pong = this.#later(() => this.#fail('PONG_TIMEOUT'), 10_000);
      } catch {
        this.#fail('PING_FAILED');
      }
    }, 20_000);
  }
  #fail(error: string) {
    this.#cancel();
    this.#error = error;
    this.#state = 'RECONNECTING';
    this.#notify();
    this.#later(
      () => this.refresh(),
      error === 'SUBSCRIPTION_REJECTED'
        ? 30_000
        : reconnectDelay(this.#attempt++, this.options.random),
    );
  }
  getSnapshot() {
    const now = Date.now();
    const sources = Object.fromEntries(
      Object.entries(this.#sources).map(([key, source]) => [
        key,
        {
          ...source,
          health: source.error
            ? 'unavailable'
            : source.receivedAtMs === null
              ? 'loading'
              : !this.#visible ||
                  this.#state === 'RECONNECTING' ||
                  now - source.receivedAtMs > 60_000 ||
                  (source.sourceEventAtMs !== null && now - source.sourceEventAtMs > 60_000)
                ? 'stale'
                : hasIssues(source.data)
                  ? 'partial'
                  : source.confirmed
                    ? 'live'
                    : 'syncing',
        },
      ]),
    ) as { [K in AccountSourceKey]: ReturnType<typeof emptySources>[K] & { health: string } };
    const effectiveMode: AccountMode =
      sources.mode.health === 'live' ? (sources.mode.data?.mode ?? 'unknown') : 'unknown';
    const times = Object.values(sources).flatMap((s) =>
      s.receivedAtMs === null ? [] : [s.receivedAtMs],
    );
    return structuredClone({
      network: 'mainnet' as const,
      capability: 'read_only' as const,
      address: this.#address,
      coin: this.#coin,
      connection: this.#state,
      generation: this.#generation,
      sources,
      effectiveMode,
      balanceSource:
        effectiveMode === 'standard'
          ? 'per_dex_and_separate_spot'
          : effectiveMode === 'unified' || effectiveMode === 'portfolio_margin'
            ? 'spot'
            : 'unconfirmed',
      modeSupported: effectiveMode === 'standard' || effectiveMode === 'unified',
      accountScope: ['native', 'xyz'] as const,
      reconciliationAtMs: this.#lastReconciledAt,
      sourceSkewMs: times.length ? Math.max(...times) - Math.min(...times) : null,
      activeSubscriptions: this.#open ? this.#subscriptions.length : 0,
      acknowledgedSubscriptions: this.#acks.size,
      error: this.#error,
      metrics: {
        ignoredOld: this.#ignored,
        invalidFrames: this.#invalid,
        ownedTimers: this.#timers.size,
      },
    });
  }
  dispose() {
    this.setAccount(null);
    this.#cancel();
    this.#owned?.dispose();
    this.#listeners.clear();
    this.#disposed = true;
  }
}
