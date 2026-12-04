import { z } from 'zod';
import {
  positiveDecimalSchema,
  unsignedDecimalSchema,
  safeUnsigned,
  compareExact,
} from '@stockperp/execution-domain';

export const DISPLAY_COINS = ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD', 'BTC'] as const;
export type DisplayCoin = (typeof DISPLAY_COINS)[number];
export const CANDLE_INTERVALS = {
  '15m': 900000,
  '1h': 3600000,
  '4h': 14400000,
  '1d': 86400000,
} as const;
export type CandleInterval = keyof typeof CANDLE_INTERVALS;
export const contextSchema = z.object({
  markPx: positiveDecimalSchema,
  prevDayPx: positiveDecimalSchema.optional(),
  dayNtlVlm: unsignedDecimalSchema.optional(),
});
export type DisplayQuote = z.infer<typeof contextSchema> & {
  coin: DisplayCoin;
  receivedAt: number;
};

/** Display data only. Execution continues to fetch and validate its own fresh evidence. */
export function decodeDisplayQuotes(
  raw: unknown,
  dex: '' | 'xyz',
  receivedAt: number,
): DisplayQuote[] {
  const [meta, contexts] = z
    .tuple([
      z.looseObject({ universe: z.array(z.looseObject({ name: z.string().min(1) })) }),
      z.array(z.unknown()),
    ])
    .parse(raw);
  const names = meta.universe.map((r) => r.name);
  if (names.length !== contexts.length || new Set(names).size !== names.length)
    throw new Error('INVALID_MARKET_CONTEXTS');
  return DISPLAY_COINS.filter((coin) => (coin.startsWith('xyz:') ? 'xyz' : '') === dex).flatMap(
    (coin) => {
      const index = names.indexOf(coin);
      if (index < 0) return [];
      const context = contextSchema.parse(contexts[index]);
      if (
        [context.markPx, context.prevDayPx, context.dayNtlVlm].some(
          (value) => value !== undefined && !Number.isFinite(Number(value)),
        )
      )
        throw new Error('INVALID_MARKET_CONTEXTS');
      return [{ ...context, coin, receivedAt }];
    },
  );
}
const candleSchema = z.looseObject({
  t: safeUnsigned,
  T: safeUnsigned,
  s: z.string(),
  i: z.string(),
  o: positiveDecimalSchema,
  h: positiveDecimalSchema,
  l: positiveDecimalSchema,
  c: positiveDecimalSchema,
  v: unsignedDecimalSchema,
  n: safeUnsigned,
});
export type DisplayCandle = z.infer<typeof candleSchema>;
const tradeSchema = z.object({
  coin: z.enum(DISPLAY_COINS),
  side: z.enum(['B', 'A']),
  px: positiveDecimalSchema,
  sz: positiveDecimalSchema,
  time: safeUnsigned,
  tid: safeUnsigned,
  hash: z.string().max(256),
});
export type MarketTrade = z.infer<typeof tradeSchema>;
export function decodeMarketTrades(raw: unknown, coin: DisplayCoin, now: number): MarketTrade[] {
  const rows = z.array(tradeSchema).max(2000).parse(raw);
  if (
    rows.some(
      (r) =>
        r.coin !== coin ||
        r.time > now + 5000 ||
        !Number.isFinite(Number(r.px)) ||
        !Number.isFinite(Number(r.sz)),
    )
  )
    throw new Error('INVALID_MARKET_TRADES');
  return rows;
}
export function mergeMarketTrades(old: MarketTrade[], incoming: MarketTrade[]) {
  const unique = new Map(old.map((r) => [r.coin + '/' + r.time + '/' + r.tid, r]));
  incoming.forEach((r) => unique.set(r.coin + '/' + r.time + '/' + r.tid, r));
  return [...unique.values()].sort((a, b) => b.time - a.time || b.tid - a.tid).slice(0, 100);
}
/** Cumulative exchange candles, never add volumes or invent empty buckets. */
export function mergeMarketCandles(old: DisplayCandle[], incoming: DisplayCandle[]) {
  const merged = new Map(old.map((c) => [c.t, c]));
  for (const c of incoming) {
    const previous = merged.get(c.t);
    if (!previous || (c.n >= previous.n && compareExact(c.v, previous.v) >= 0)) merged.set(c.t, c);
  }
  return [...merged.values()].sort((a, b) => a.t - b.t).slice(-180);
}
export function decodeDisplayCandles(
  raw: unknown,
  coin: DisplayCoin,
  interval: CandleInterval,
  start: number,
  end: number,
): DisplayCandle[] {
  const candles = z.array(candleSchema).max(500).parse(raw);
  const times = new Set<number>();
  for (const c of candles) {
    if (
      c.s !== coin ||
      c.i !== interval ||
      c.t < start ||
      c.t > end ||
      c.t % CANDLE_INTERVALS[interval] !== 0 ||
      c.T !== c.t + CANDLE_INTERVALS[interval] - 1 ||
      times.has(c.t) ||
      compareExact(c.h, c.l) < 0 ||
      [c.o, c.c].some((p) => compareExact(p, c.l) < 0 || compareExact(p, c.h) > 0) ||
      [c.o, c.h, c.l, c.c, c.v].some((v) => !Number.isFinite(Number(v)))
    )
      throw new Error('INVALID_CANDLES');
    times.add(c.t);
  }
  return candles.sort((a, b) => a.t - b.t);
}
