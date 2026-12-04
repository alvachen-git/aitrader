import { z } from 'zod';
import {
  accountAddress,
  accountDex,
  decodeClearinghouse,
  decodeSpot,
  decodeOrders,
  decodeLimits,
} from './schema';
import { quoteCoinSchema } from '../quotes/protocol';
export const accountSubscriptionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('clearinghouseState'), user: accountAddress, dex: accountDex }),
  z.strictObject({ type: z.literal('openOrders'), user: accountAddress, dex: accountDex }),
  z.strictObject({
    type: z.literal('spotState'),
    user: accountAddress,
    isPortfolioMargin: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('activeAssetData'),
    user: accountAddress,
    coin: quoteCoinSchema,
  }),
]);
export type AccountSubscription = z.infer<typeof accountSubscriptionSchema>;
// Mainnet acknowledges the default spot stream with ignorePortfolioMargin:false,
// although the documented request uses isPortfolioMargin. Keep this inbound-only:
// the two flags are not interchangeable, especially when either is true.
const acknowledgedSubscriptionSchema = z.union([
  accountSubscriptionSchema,
  z.strictObject({
    type: z.literal('spotState'),
    user: accountAddress,
    isPortfolioMargin: z.boolean().optional(),
    ignorePortfolioMargin: z.boolean(),
  }),
]);
type AcknowledgedSubscription = z.infer<typeof acknowledgedSubscriptionSchema>;

export function matchesAccountSubscriptionAck(
  requested: AccountSubscription,
  ack: AcknowledgedSubscription,
) {
  if (requested.user.toLowerCase() !== ack.user.toLowerCase()) return false;
  switch (requested.type) {
    case 'clearinghouseState':
    case 'openOrders':
      return ack.type === requested.type && ack.dex === requested.dex;
    case 'activeAssetData':
      return ack.type === requested.type && ack.coin === requested.coin;
    case 'spotState':
      if (ack.type !== requested.type) return false;
      if ('ignorePortfolioMargin' in ack)
        return (
          ack.ignorePortfolioMargin === false &&
          requested.isPortfolioMargin !== true &&
          ack.isPortfolioMargin !== true
        );
      return (requested.isPortfolioMargin ?? false) === (ack.isPortfolioMargin ?? false);
  }
}
export function decodeAccountMessage(raw: string) {
  if (new TextEncoder().encode(raw).length > 1024 * 1024)
    throw new Error('ACCOUNT_FRAME_TOO_LARGE');
  const message = z
    .object({ channel: z.string(), data: z.unknown().optional() })
    .parse(JSON.parse(raw));
  if (message.channel === 'pong') return { channel: 'pong' } as const;
  if (message.channel === 'error') return { channel: 'error' } as const;
  if (message.channel === 'subscriptionResponse')
    return {
      channel: 'ack',
      ...z
        .object({
          method: z.enum(['subscribe', 'unsubscribe']),
          subscription: acknowledgedSubscriptionSchema,
        })
        .parse(message.data),
    } as const;
  const identity = z.object({ user: accountAddress }).parse(message.data);
  switch (message.channel) {
    case 'clearinghouseState': {
      const data = z
        .object({ dex: accountDex, clearinghouseState: z.unknown() })
        .parse(message.data);
      return {
        channel: 'clearinghouseState',
        user: identity.user,
        dex: data.dex,
        data: decodeClearinghouse(data.clearinghouseState, data.dex),
      } as const;
    }
    case 'openOrders': {
      const data = z.object({ dex: accountDex, orders: z.unknown() }).parse(message.data);
      return {
        channel: 'openOrders',
        user: identity.user,
        dex: data.dex,
        data: decodeOrders(data.orders, data.dex),
      } as const;
    }
    case 'spotState': {
      const data = z.object({ spotState: z.unknown() }).parse(message.data);
      return {
        channel: 'spotState',
        user: identity.user,
        data: decodeSpot(data.spotState),
      } as const;
    }
    case 'activeAssetData': {
      const { coin } = z.object({ coin: quoteCoinSchema }).parse(message.data);
      return {
        channel: 'activeAssetData',
        user: identity.user,
        coin,
        data: decodeLimits(message.data, identity.user, coin),
      } as const;
    }
    default:
      throw new Error('UNSUPPORTED_ACCOUNT_CHANNEL');
  }
}
