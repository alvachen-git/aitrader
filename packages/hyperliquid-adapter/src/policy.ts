import { z } from 'zod';

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const dex = z.enum(['', 'xyz']);
const coin = z.enum(['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD']);
const interval = z.enum(['1m', '15m', '1h']);
const milliseconds = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export class ReadOnlyViolation extends Error {
  readonly code = 'READ_ONLY_VIOLATION';
  constructor(message = 'Request is outside the S1 read-only contract.') {
    super(message);
    this.name = 'ReadOnlyViolation';
  }
}

export const infoRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('perpDexs') }),
  z.strictObject({ type: z.literal('meta'), dex }),
  z.strictObject({ type: z.literal('metaAndAssetCtxs'), dex }),
  z.strictObject({ type: z.literal('spotMeta') }),
  z.strictObject({ type: z.literal('l2Book'), coin }),
  z.strictObject({ type: z.literal('recentTrades'), coin }),
  z.strictObject({
    type: z.literal('candleSnapshot'),
    req: z
      .strictObject({ coin, interval, startTime: milliseconds, endTime: milliseconds })
      .refine((value) => value.startTime <= value.endTime),
  }),
  z.strictObject({ type: z.literal('perpsAtOpenInterestCap'), dex }),
  z.strictObject({ type: z.literal('perpDexStatus'), dex }),
  z.strictObject({ type: z.literal('userAbstraction'), user: address }),
  z.strictObject({ type: z.literal('spotClearinghouseState'), user: address }),
  z.strictObject({ type: z.literal('clearinghouseState'), user: address, dex }),
  z.strictObject({ type: z.literal('frontendOpenOrders'), user: address, dex }),
  z.strictObject({ type: z.literal('openOrders'), user: address, dex }),
  z.strictObject({ type: z.literal('activeAssetData'), user: address, coin }),
]);
export type InfoRequest = z.infer<typeof infoRequestSchema>;

export const subscriptionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('activeAssetCtx'), coin }),
  z.strictObject({ type: z.literal('l2Book'), coin }),
  z.strictObject({ type: z.literal('trades'), coin }),
  z.strictObject({ type: z.literal('candle'), coin, interval }),
  z.strictObject({ type: z.literal('clearinghouseState'), user: address, dex }),
  z.strictObject({ type: z.literal('openOrders'), user: address, dex }),
  z.strictObject({
    type: z.literal('spotState'),
    user: address,
    isPortfolioMargin: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('activeAssetData'), user: address, coin }),
]);
const websocketMessageSchema = z.union([
  z.strictObject({ method: z.literal('ping') }),
  z.strictObject({
    method: z.enum(['subscribe', 'unsubscribe']),
    subscription: subscriptionSchema,
  }),
]);

/** Parsing produces a new, strict object; callers cannot mutate it during a send. */
export function parseInfoRequest(endpoint: unknown, payload: unknown): InfoRequest {
  if (endpoint !== 'info') throw new ReadOnlyViolation('Only the fixed /info endpoint is allowed.');
  const parsed = infoRequestSchema.safeParse(payload);
  if (!parsed.success) throw new ReadOnlyViolation();
  return parsed.data;
}

export function serializeReadOnlyWsMessage(input: unknown): string {
  const parsed = websocketMessageSchema.safeParse(input);
  if (!parsed.success)
    throw new ReadOnlyViolation('Only S1 subscriptions, unsubscriptions and ping are allowed.');
  return JSON.stringify(parsed.data);
}

/** Serialization boundary only; QuoteSession owns public connection lifecycle and decoding. */
export function createReadOnlyWsSender(socket: Pick<WebSocket, 'send'>) {
  return Object.freeze({
    send(input: unknown): void {
      socket.send(serializeReadOnlyWsMessage(input));
    },
  });
}

const walletReadRequestSchema = z.strictObject({
  method: z.enum(['eth_requestAccounts', 'eth_accounts', 'eth_chainId']),
  params: z.tuple([]).optional(),
});
export interface WalletReadProvider {
  request(input: { method: string; params?: readonly unknown[] }): Promise<unknown>;
}

/** Connection is explicit; creating this wrapper does not invoke the provider. */
export function createReadOnlyWalletProvider(provider: WalletReadProvider): WalletReadProvider {
  return Object.freeze({
    async request(input: unknown): Promise<unknown> {
      const parsed = walletReadRequestSchema.safeParse(input);
      if (!parsed.success)
        throw new ReadOnlyViolation(
          'Wallet signing and transaction methods are unavailable in S1.',
        );
      return provider.request({ method: parsed.data.method });
    },
  });
}
