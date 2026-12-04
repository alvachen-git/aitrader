import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import {
  TESTNET_ENVIRONMENT,
  testnetCacheKey,
  testnetMarketKeySchema,
  testnetReferenceSchema,
  type TestnetMarketKey,
  type TestnetReference,
  type MarginConstraint,
} from '@stockperp/execution-domain';
import { z } from 'zod';
import { publicRequestSchema, type TestnetPublicTransport } from './http';
import { dexSlotsSchema, metaSchema, spotMetaSchema } from './public';

export type TestnetSnapshot = Awaited<ReturnType<TestnetPublicTransport['request']>>;
export type TestnetMarket = Readonly<{
  reference: TestnetReference;
  szDecimals: number;
  maxLeverage: number;
  marginTableId: number | null;
  onlyIsolated: boolean;
  marginMode: string;
  marginConstraint: MarginConstraint;
  isDelisted: boolean;
  deployerFeeScale: string | null;
  collateral: Readonly<{ index: number; name: string; tokenId: string }>;
}>;
export const TESTNET_CANDIDATES = ['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'] as const;
const snapshotSchema = z
  .strictObject({
    network: z.literal(EXECUTION_PROFILE.network),
    endpoint: z.literal(TESTNET_ENVIRONMENT.infoUrl),
    request: publicRequestSchema,
    startedAtMs: z.number().int().nonnegative().safe(),
    receivedAtMs: z.number().int().nonnegative().safe(),
    data: z.unknown(),
  })
  .refine((v) => v.receivedAtMs >= v.startedAtMs);
function marginConstraint(asset: {
  marginMode?: string | undefined;
  onlyIsolated?: boolean | undefined;
}): MarginConstraint {
  if (asset.marginMode !== undefined) {
    if (asset.onlyIsolated === false) return 'unknown';
    if (asset.marginMode === 'noCross') return 'isolated_only';
    if (asset.marginMode === 'strictIsolated') return 'strict_isolated';
    return 'unknown';
  }
  return asset.onlyIsolated ? 'isolated_only' : 'unspecified';
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]) => JSON.stringify(key) + ':' + canonical(child))
        .join(',') +
      '}'
    );
  return JSON.stringify(value) ?? 'null';
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

/** No mainnet registry reuse; every index comes from this testnet metadata generation. */
export class TestnetRegistry {
  private constructor(
    readonly revision: string,
    readonly receivedAtMs: number,
    readonly markets: readonly TestnetMarket[],
    private readonly metadata: Readonly<Record<string, string>>,
  ) {
    Object.freeze(this);
  }

  static async create(input: readonly TestnetSnapshot[]) {
    const snapshots = structuredClone(input).map((value) => snapshotSchema.parse(value));
    if (snapshots.length !== 4) throw new Error('EXPECTED_FOUR_METADATA_SOURCES');
    function one(type: string, dex?: string) {
      const matches = snapshots.filter(
        (s) =>
          s.request.type === type &&
          (dex === undefined || ('dex' in s.request && s.request.dex === dex)),
      );
      if (matches.length !== 1) throw new Error('AMBIGUOUS_METADATA_SOURCE');
      return matches[0]!;
    }
    const slots = dexSlotsSchema.parse(one('perpDexs').data);
    const spot = spotMetaSchema.parse(one('spotMeta').data);
    const sources = (['', 'xyz'] as const).map((dex) => ({
      dex,
      meta: metaSchema.parse(one('meta', dex).data),
    }));
    if (slots[0] !== null) throw new Error('INVALID_NATIVE_SLOT');
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(
        canonical({
          network: EXECUTION_PROFILE.network,
          slots,
          spot,
          sources,
        }),
      ),
    );
    const revision = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    const markets: TestnetMarket[] = [];
    for (const { dex, meta } of sources) {
      const matches = slots.flatMap((slot, index) => (slot?.name === dex ? [index] : []));
      if (dex && (matches.length !== 1 || matches[0] === 0)) throw new Error('AMBIGUOUS_DEX_SLOT');
      const dexIndex = dex ? matches[0]! : 0;
      const names = meta.universe.map((asset) => asset.name);
      if (new Set(names).size !== names.length) throw new Error('DUPLICATE_MARKET');
      const collateralRows = spot.tokens.filter((token) => token.index === meta.collateralToken);
      if (collateralRows.length !== 1) throw new Error('AMBIGUOUS_COLLATERAL');
      const collateral = collateralRows[0]!;
      for (const [index, asset] of meta.universe.entries()) {
        // Validate all prefixes, including unselected rows, before trusting their positions.
        const key = testnetMarketKeySchema.parse({
          network: EXECUTION_PROFILE.network,
          dex,
          coin: asset.name,
        });
        if (!TESTNET_CANDIDATES.some((coin) => coin === asset.name)) continue;
        if (dex && index >= 10_000) throw new Error('ASSET_INDEX_OVERFLOW');
        const reference = testnetReferenceSchema.parse({
          key,
          assetId: dex ? 100_000 + dexIndex * 10_000 + index : index,
          revision,
        });
        markets.push(
          freeze({
            reference,
            szDecimals: asset.szDecimals,
            maxLeverage: asset.maxLeverage,
            marginTableId: asset.marginTableId ?? null,
            onlyIsolated: asset.onlyIsolated ?? false,
            marginMode: asset.marginMode ?? (asset.onlyIsolated ? 'isolatedOnly' : 'default'),
            marginConstraint: marginConstraint(asset),
            isDelisted: asset.isDelisted ?? false,
            deployerFeeScale: asset.deployerFeeScale ?? null,
            collateral: {
              index: collateral.index,
              name: collateral.name,
              tokenId: collateral.tokenId,
            },
          }),
        );
      }
    }
    return new TestnetRegistry(
      revision,
      Math.min(...snapshots.map((s) => s.receivedAtMs)),
      freeze(markets),
      freeze(Object.fromEntries(sources.map(({ dex, meta }) => [dex, canonical(meta)]))),
    );
  }

  resolve(key: TestnetMarketKey): TestnetMarket {
    const parsed = testnetMarketKeySchema.parse(key);
    const market = this.markets.find(
      (m) => m.reference.key.dex === parsed.dex && m.reference.key.coin === parsed.coin,
    );
    if (!market) throw new Error('MARKET_NOT_IN_REGISTRY');
    return market;
  }

  assertCurrent(reference: TestnetReference): TestnetMarket {
    const parsed = testnetReferenceSchema.parse(reference);
    const market = this.resolve(parsed.key);
    if (testnetCacheKey(market.reference) !== testnetCacheKey(parsed))
      throw new Error('STALE_MARKET_REFERENCE');
    return market;
  }

  assertMetadata(dex: 'xyz', raw: unknown) {
    const meta = metaSchema.parse(raw);
    if (canonical(meta) !== this.metadata[dex]) throw new Error('PREVIEW_CHANGED');
    return meta;
  }
}
