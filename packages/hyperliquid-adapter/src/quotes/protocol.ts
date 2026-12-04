import { z } from 'zod';
import { decodeContext, decodePublicResponse, type ResponseOf } from '../schemas/public';

export const quoteCoinSchema = z.enum(['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD']);
export const quoteIntervalSchema = z.enum(['1m', '15m', '1h']);
export type QuoteCoin = z.infer<typeof quoteCoinSchema>;
export type QuoteInterval = z.infer<typeof quoteIntervalSchema>;
export const intervalMs = { '1m': 60_000, '15m': 900_000, '1h': 3_600_000 } as const;
export const quoteSubscriptionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('activeAssetCtx'), coin: quoteCoinSchema }),
  z.strictObject({ type: z.literal('l2Book'), coin: quoteCoinSchema }),
  z.strictObject({ type: z.literal('trades'), coin: quoteCoinSchema }),
  z.strictObject({
    type: z.literal('candle'),
    coin: quoteCoinSchema,
    interval: quoteIntervalSchema,
  }),
]);
export type QuoteSubscription = z.infer<typeof quoteSubscriptionSchema>;
const acknowledgedSubscriptionSchema = z.union([
  z
    .strictObject({
      type: z.literal('l2Book'),
      coin: quoteCoinSchema,
      nSigFigs: z.null().optional(),
      mantissa: z.null().optional(),
      fast: z.literal(false).optional(),
    })
    .transform(({ type, coin }) => ({ type, coin })),
  quoteSubscriptionSchema,
]);
export type Book = NonNullable<ResponseOf<'l2Book'>['data']>;
export type Trade = ResponseOf<'recentTrades'>['data'][number];
export type Candle = ResponseOf<'candleSnapshot'>['data'][number];
export function subscriptionKey(subscription: QuoteSubscription): string {
  return JSON.stringify(quoteSubscriptionSchema.parse(subscription));
}

export function decodeQuoteMessage(raw: string) {
  if (new TextEncoder().encode(raw).length > 1024 * 1024) throw new Error('WS_MESSAGE_TOO_LARGE');
  const envelope = z
    .object({ channel: z.string(), data: z.unknown().optional() })
    .parse(JSON.parse(raw) as unknown);
  switch (envelope.channel) {
    case 'pong':
      return { channel: 'pong' } as const;
    case 'subscriptionResponse': {
      const data = z
        .object({
          method: z.enum(['subscribe', 'unsubscribe']),
          subscription: acknowledgedSubscriptionSchema,
        })
        .parse(envelope.data);
      return { channel: 'subscriptionResponse', ...data } as const;
    }
    case 'error':
      return { channel: 'error', message: z.string().max(4096).parse(envelope.data) } as const;
    case 'activeAssetCtx': {
      const data = z.object({ coin: quoteCoinSchema, ctx: z.unknown() }).parse(envelope.data);
      return {
        channel: 'activeAssetCtx',
        coin: data.coin,
        data: decodeContext(data.ctx, 0),
      } as const;
    }
    case 'l2Book': {
      const { coin } = z.object({ coin: quoteCoinSchema }).parse(envelope.data);
      const decoded = decodePublicResponse({ type: 'l2Book', coin }, envelope.data);
      if (decoded.type !== 'l2Book' || !decoded.data) throw new Error('INVALID_WS_BOOK');
      return { channel: 'l2Book', coin, data: decoded.data } as const;
    }
    case 'trades': {
      const list = z.array(z.unknown()).max(2000).parse(envelope.data);
      if (!list.length) return { channel: 'empty' } as const;
      const { coin } = z.object({ coin: quoteCoinSchema }).parse(list[0]);
      const decoded = decodePublicResponse({ type: 'recentTrades', coin }, list);
      if (decoded.type !== 'recentTrades') throw new Error('INVALID_WS_TRADES');
      return { channel: 'trades', coin, data: decoded.data } as const;
    }
    case 'candle': {
      // The official type table says Candle[], while the live feed also sends one Candle.
      const list = z
        .array(z.unknown())
        .max(5000)
        .parse(Array.isArray(envelope.data) ? envelope.data : [envelope.data]);
      if (!list.length) return { channel: 'empty' } as const;
      const { s: coin, i: interval } = z
        .object({ s: quoteCoinSchema, i: quoteIntervalSchema })
        .parse(list[0]);
      const decoded = decodePublicResponse(
        {
          type: 'candleSnapshot',
          req: { coin, interval, startTime: 0, endTime: Number.MAX_SAFE_INTEGER },
        },
        list,
      );
      if (decoded.type !== 'candleSnapshot') throw new Error('INVALID_WS_CANDLES');
      return { channel: 'candle', coin, interval, data: decoded.data } as const;
    }
    default:
      throw new Error('UNSUPPORTED_WS_CHANNEL');
  }
}
export type QuoteMessage = ReturnType<typeof decodeQuoteMessage>;
