import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';

/** Build-bound environment. Runtime arguments cannot select a network or endpoint. */
export const TESTNET_ENVIRONMENT = Object.freeze({
  network: EXECUTION_PROFILE.network,
  capability: 'public_read_only',
  infoUrl: EXECUTION_PROFILE.infoUrl,
} as const);

export const testnetMarketKeySchema = z
  .strictObject({
    network: z.literal(EXECUTION_PROFILE.network),
    dex: z.enum(['', 'xyz']),
    coin: z.string().min(1).max(128),
  })
  .refine(
    ({ dex, coin }) => (dex ? /^xyz:[A-Za-z0-9_-]+$/.test(coin) : /^[A-Za-z0-9_-]+$/.test(coin)),
    'Coin must include exactly its DEX prefix.',
  );
export type TestnetMarketKey = z.infer<typeof testnetMarketKeySchema>;

export const testnetReferenceSchema = z.strictObject({
  key: testnetMarketKeySchema,
  assetId: z.number().int().nonnegative().safe(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});
export type TestnetReference = z.infer<typeof testnetReferenceSchema>;

/** JSON tuple avoids delimiter collisions; runtime parsing rejects the other network. */
export function testnetCacheKey(reference: TestnetReference): string {
  const { key, assetId, revision } = testnetReferenceSchema.parse(reference);
  return JSON.stringify(['stockperp', key.network, key.dex, key.coin, assetId, revision]);
}

export type ExecutionReference = TestnetReference;
export type ExecutionMarketKey = TestnetMarketKey;
export const executionReferenceSchema = testnetReferenceSchema;
export const executionMarketKeySchema = testnetMarketKeySchema;
export const executionCacheKey = testnetCacheKey;
export { EXECUTION_PROFILE };
