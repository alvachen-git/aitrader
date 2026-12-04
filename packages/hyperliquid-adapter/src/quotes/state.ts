import { bookMidAndSpread, compareDecimalStrings, type MarketRecord } from '@stockperp/domain';
import type { DecodedContext } from '../schemas/public';
import type { MarketRegistry } from '../markets/registry';
import {
  intervalMs,
  type Book,
  type Candle,
  type QuoteCoin,
  type QuoteInterval,
  type Trade,
} from './protocol';

export type ConnectionState = 'DISCONNECTED' | 'CONNECTING' | 'SYNCING' | 'LIVE' | 'RECONNECTING';
export type SourceClock = {
  receivedAtMs: number | null;
  sourceEventAtMs: number | null;
  origin: 'http' | 'ws' | null;
  error: string | null;
};
const emptyClock = (): SourceClock => ({
  receivedAtMs: null,
  sourceEventAtMs: null,
  origin: null,
  error: null,
});
export function dataAge(clock: SourceClock, now: number): number | null {
  if (clock.receivedAtMs === null) return null;
  return Math.max(
    0,
    now - clock.receivedAtMs,
    clock.sourceEventAtMs === null ? 0 : now - clock.sourceEventAtMs,
  );
}
function health(clock: SourceClock, now: number, threshold: number, connected: boolean) {
  const age = dataAge(clock, now);
  if (clock.error) return 'unavailable' as const;
  if (age === null) return 'pending' as const;
  return !connected || age > threshold ? ('stale' as const) : ('fresh' as const);
}
function sameBar(a: Candle, b: Candle) {
  return (
    ['t', 'T', 's', 'i', 'n'].every((field) => a[field] === b[field]) &&
    (['o', 'h', 'l', 'c', 'v'] as const).every(
      (field) => compareDecimalStrings(a[field], b[field]) === 0,
    )
  );
}

/** All mutations are generation-fenced by QuoteSession; this store only reconciles source data. */
export class QuoteDataStore {
  readonly contexts = new Map<
    QuoteCoin,
    { data: DecodedContext; clock: SourceClock; wsConfirmed: boolean }
  >();
  readonly #trades = new Map<string, Trade>();
  readonly #candles = new Map<number, Candle>();
  readonly #ambiguousBuckets = new Set<number>();
  book: Book | null = null;
  bookClock = emptyClock();
  tradeClock = emptyClock();
  candleClock = emptyClock();
  bookWsConfirmed = false;
  rejectedOld = 0;
  duplicates = 0;
  conflicts = 0;
  constructor(
    readonly coin: QuoteCoin,
    readonly interval: QuoteInterval,
  ) {}

  seedRegistry(registry: MarketRegistry) {
    this.contexts.clear();
    for (const market of registry.candidates()) {
      const context = registry.context(market.key);
      if (context?.data)
        this.contexts.set(market.key.coin as QuoteCoin, {
          data: context.data,
          clock: {
            receivedAtMs: context.receivedAtMs,
            sourceEventAtMs: null,
            origin: 'http',
            error: null,
          },
          wsConfirmed: false,
        });
    }
  }
  resetConfirmation() {
    this.bookWsConfirmed = false;
    for (const entry of this.contexts.values()) entry.wsConfirmed = false;
  }
  /** A new connection generation may repair quarantined data from a fresh HTTP/WS baseline. */
  prepareRebaseline(): number | null {
    const earliest = this.#ambiguousBuckets.size ? Math.min(...this.#ambiguousBuckets) : null;
    for (const start of this.#ambiguousBuckets) this.#candles.delete(start);
    this.#ambiguousBuckets.clear();
    if (this.candleClock.error) this.candleClock = emptyClock();
    if (this.tradeClock.error) {
      this.#trades.clear();
      this.tradeClock = emptyClock();
    }
    if (this.bookClock.error) {
      this.book = null;
      this.bookClock = emptyClock();
    }
    return earliest;
  }
  applyContext(coin: QuoteCoin, data: DecodedContext, receivedAtMs: number) {
    this.contexts.set(coin, {
      data,
      clock: {
        receivedAtMs,
        sourceEventAtMs: null,
        origin: 'ws',
        error:
          data.values.markPx === null || data.values.oraclePx === null
            ? 'CONTEXT_PRICE_UNAVAILABLE'
            : null,
      },
      wsConfirmed: true,
    });
  }
  applyBook(data: Book | null, receivedAtMs: number, origin: 'http' | 'ws') {
    if (!data) {
      if (this.bookClock.origin === 'ws') return;
      this.book = null;
      this.bookClock = { receivedAtMs, sourceEventAtMs: null, origin, error: 'BOOK_UNAVAILABLE' };
      return;
    }
    if (data.coin !== this.coin) throw new Error('WRONG_MARKET');
    if (data.time > receivedAtMs + 60_000) {
      this.bookClock.error = 'FUTURE_SOURCE_TIME';
      return;
    }
    if (this.book && data.time < this.book.time) {
      this.rejectedOld++;
      return;
    }
    if (this.book && data.time === this.book.time) {
      if (JSON.stringify(data.levels) !== JSON.stringify(this.book.levels)) {
        this.bookClock.error = 'CONFLICTING_BOOK_TIME';
        this.conflicts++;
        return;
      }
      this.duplicates++;
      if (origin === 'ws') this.bookWsConfirmed = true;
      return; // Replayed timestamps cannot refresh data age.
    }
    this.book = data; // l2Book is a full replacement, including removed levels.
    this.bookClock = { receivedAtMs, sourceEventAtMs: data.time, origin, error: null };
    if (origin === 'ws') this.bookWsConfirmed = true;
  }
  applyTrades(data: readonly Trade[], receivedAtMs: number, origin: 'http' | 'ws') {
    let changed = false;
    for (const trade of data) {
      if (trade.coin !== this.coin) throw new Error('WRONG_MARKET');
      if (trade.time > receivedAtMs + 60_000) {
        this.tradeClock.error = 'FUTURE_SOURCE_TIME';
        continue;
      }
      const key = JSON.stringify([trade.time, trade.coin, trade.tid]);
      const previous = this.#trades.get(key);
      if (previous) {
        this.duplicates++;
        if (['px', 'sz', 'side', 'hash'].some((field) => previous[field] !== trade[field])) {
          this.conflicts++;
          this.tradeClock.error = 'CONFLICTING_TRADE';
        }
      } else {
        this.#trades.set(key, trade);
        changed = true;
      }
    }
    const ordered = this.trades();
    for (const trade of ordered.slice(200))
      this.#trades.delete(JSON.stringify([trade.time, trade.coin, trade.tid]));
    if (changed || this.tradeClock.receivedAtMs === null)
      this.tradeClock = {
        receivedAtMs,
        sourceEventAtMs: ordered[0]?.time ?? null,
        origin,
        error: this.tradeClock.error,
      };
  }
  applyCandles(data: readonly Candle[], receivedAtMs: number, origin: 'http' | 'ws') {
    let changed = false;
    for (const bar of data) {
      if (bar.s !== this.coin || bar.i !== this.interval) throw new Error('WRONG_SUBSCRIPTION');
      if (bar.t > receivedAtMs + 60_000) {
        this.candleClock.error = 'FUTURE_CANDLE';
        continue;
      }
      const previous = this.#candles.get(bar.t);
      if (previous) {
        if (sameBar(bar, previous)) {
          this.duplicates++;
          continue;
        }
        if (bar.n < previous.n || compareDecimalStrings(bar.v, previous.v) < 0) {
          this.rejectedOld++;
          continue;
        }
        // t/T describe the bucket, not an update sequence. Accept a provably richer aggregate only.
        if (
          bar.n <= previous.n ||
          compareDecimalStrings(bar.o, previous.o) !== 0 ||
          bar.T !== previous.T ||
          compareDecimalStrings(bar.h, previous.h) < 0 ||
          compareDecimalStrings(bar.l, previous.l) > 0
        ) {
          this.conflicts++;
          this.#ambiguousBuckets.add(bar.t);
          this.candleClock.error = 'UNORDERED_CANDLE_UPDATE';
          continue;
        }
      }
      this.#candles.set(bar.t, bar);
      changed = true;
    }
    for (const bar of this.candles().slice(0, -500)) {
      this.#candles.delete(bar.t);
      this.#ambiguousBuckets.delete(bar.t);
    }
    if (changed || this.candleClock.receivedAtMs === null)
      this.candleClock = {
        receivedAtMs,
        sourceEventAtMs: null,
        origin,
        error: this.candleClock.error,
      };
  }
  trades(): Trade[] {
    return [...this.#trades.values()].sort((a, b) => b.time - a.time || b.tid - a.tid);
  }
  candles(): Candle[] {
    return [...this.#candles.values()].sort((a, b) => a.t - b.t);
  }
  canSync(markets: readonly MarketRecord[], now: number): boolean {
    return (
      this.bookWsConfirmed &&
      health(this.bookClock, now, 5000, true) === 'fresh' &&
      !this.candleClock.error &&
      !this.tradeClock.error &&
      markets
        .filter((market) => market.discovery === 'found' && market.protocolStatus !== 'delisted')
        .every((market) => {
          const entry = this.contexts.get(market.key.coin as QuoteCoin);
          return entry?.wsConfirmed && health(entry.clock, now, 15_000, true) === 'fresh';
        })
    );
  }
  snapshot(connection: ConnectionState, markets: readonly MarketRecord[], now = Date.now()) {
    const connected = connection === 'LIVE' || connection === 'SYNCING';
    const bookHealth = health(this.bookClock, now, 5000, connected);
    const bids = this.book?.levels[0] ?? [];
    const asks = this.book?.levels[1] ?? [];
    const shape = !this.book
      ? 'unavailable'
      : !bids.length && !asks.length
        ? 'empty'
        : !bids.length || !asks.length
          ? 'one_sided'
          : 'two_sided';
    const eligible = connection === 'LIVE' && bookHealth === 'fresh' && shape === 'two_sided';
    const top = eligible ? bookMidAndSpread(bids[0]!.px, asks[0]!.px) : { mid: null, spread: null };
    const trades = this.trades();
    const candles = this.candles();
    return structuredClone({
      coin: this.coin,
      interval: this.interval,
      markets: markets.map((market) => {
        const entry = this.contexts.get(market.key.coin as QuoteCoin);
        return {
          identity: market,
          context: entry?.data ?? null,
          clock: entry?.clock ?? emptyClock(),
          health: entry ? health(entry.clock, now, 15_000, connected) : 'unavailable',
          ageMs: entry ? dataAge(entry.clock, now) : null,
        };
      }),
      book: {
        data: this.book,
        clock: this.bookClock,
        health: bookHealth,
        ageMs: dataAge(this.bookClock, now),
        shape,
        estimateEligible: eligible,
        ...top,
      },
      trades: {
        data: trades,
        clock: this.tradeClock,
        last: trades[0] ?? null,
        lastAgeMs: trades[0] ? Math.max(0, now - trades[0].time) : null,
        history: 'bounded_recent_trades',
      },
      candles: {
        data: candles,
        clock: this.candleClock,
        lastBucketClosed: candles.at(-1) ? candles.at(-1)!.T < now : null,
        noTradeOrMissingBuckets: candles
          .slice(1)
          .some((bar, index) => bar.t - candles[index]!.t > intervalMs[this.interval]),
        limit: 500,
      },
      counters: {
        rejectedOld: this.rejectedOld,
        duplicates: this.duplicates,
        conflicts: this.conflicts,
      },
    });
  }
}
