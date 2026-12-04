import {
  S1_MARKET_CANDIDATES,
  marketKeyId,
  normalizeMarginMode,
  compareDecimalStrings,
  type MarketKey,
  type MarketRecord,
  type MarketReference,
} from '@stockperp/domain';
import {
  PublicResponseError,
  type DecodedMeta,
  type DecodedContext,
  type ResponseOf,
} from '../schemas/public';

export type RegistrySource = Readonly<{
  dex: string;
  receivedAtMs: number;
  response: ResponseOf<'meta' | 'metaAndAssetCtxs'>;
}>;
export type RegistryInput = Readonly<{
  perpDexs: ResponseOf<'perpDexs'>;
  spotMeta: ResponseOf<'spotMeta'>;
  sources: readonly RegistrySource[];
}>;
export type MarketContext = Readonly<{
  key: MarketKey;
  receivedAtMs: number;
  sourceEventAtMs: null;
  state: 'available' | 'degraded' | 'unavailable';
  reason: string | null;
  data: DecodedContext | null;
}>;

function object(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}
function fields(raw: unknown, keys: readonly string[]) {
  const row = object(raw);
  return Object.fromEntries(keys.filter((key) => key in row).map((key) => [key, row[key]]));
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object')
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
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function metadata(source: RegistrySource): DecodedMeta {
  return source.response.type === 'meta' ? source.response.data : source.response.data.meta;
}

function resolveTable(meta: DecodedMeta, id: number | undefined): MarketRecord['marginTable'] {
  if (id === undefined) return null;
  const matches = meta.marginTables.filter((row) => Array.isArray(row.raw) && row.raw[0] === id);
  if (matches.length > 1) return null;
  const explicit = matches[0]?.value;
  if (matches.length && !explicit) return null;
  if (id < 50) {
    if (
      explicit &&
      (explicit[1].marginTiers.length !== 1 ||
        explicit[1].marginTiers[0]?.maxLeverage !== id ||
        compareDecimalStrings(explicit[1].marginTiers[0].lowerBound, '0') !== 0)
    )
      return null;
    return {
      source: explicit ? 'explicit' : 'implicit_id',
      tiers: [{ lowerBound: '0', maxLeverage: id }],
    };
  }
  return explicit ? { source: 'explicit', tiers: explicit[1].marginTiers } : null;
}

/** Immutable registry. It never sends requests or infers a trade permission. */
export class MarketRegistry {
  readonly revision: string;
  readonly #markets: ReadonlyMap<string, MarketRecord>;
  readonly #contexts: ReadonlyMap<string, MarketContext>;

  private constructor(
    revision: string,
    markets: Map<string, MarketRecord>,
    contexts: Map<string, MarketContext>,
  ) {
    this.revision = revision;
    this.#markets = markets;
    this.#contexts = contexts;
    Object.freeze(this);
  }

  static async create(input: RegistryInput): Promise<MarketRegistry> {
    // Detach from callers before hashing asynchronously; mutations cannot race the digest.
    const snapshot = structuredClone(input);
    const sourceNames = snapshot.sources.map((source) => source.dex);
    if (new Set(sourceNames).size !== sourceNames.length)
      throw new PublicResponseError([
        {
          path: 'sources',
          code: 'DUPLICATE_DEX_SOURCE',
          message: 'One authoritative metadata response per DEX is required.',
        },
      ]);
    for (const source of snapshot.sources) {
      if (
        (source.dex !== '' && !/^[A-Za-z0-9_-]+$/.test(source.dex)) ||
        !Number.isSafeInteger(source.receivedAtMs) ||
        source.receivedAtMs < 0
      )
        throw new PublicResponseError([
          { path: 'sources', code: 'INVALID_SOURCE', message: 'Invalid DEX or receipt time.' },
        ]);
    }
    const markets = new Map<string, MarketRecord>();
    const contexts = new Map<string, MarketContext>();
    const tokens = snapshot.spotMeta.data.tokens;
    const dexSlots = snapshot.perpDexs.data;
    const revisionSources: unknown[] = [];

    for (const source of snapshot.sources) {
      const meta = metadata(source);
      const dexIndices = dexSlots.flatMap((row, index) =>
        row?.value?.name === source.dex ? [index] : [],
      );
      const dexIndex =
        source.dex === ''
          ? dexSlots[0] === null
            ? 0
            : null
          : dexIndices.length === 1 && dexIndices[0] !== 0
            ? dexIndices[0]!
            : null;
      const names = meta.universe.map((row) => object(row.raw).name);
      const collateralRows = tokens.filter((row) => object(row.raw).index === meta.collateralToken);
      const collateral = collateralRows.length === 1 ? (collateralRows[0]?.value ?? null) : null;
      revisionSources.push({
        dex: source.dex,
        ruleValidation: {
          envelope: meta.issues.length === 0,
          assets: meta.universe.map((row) => row.value !== null),
          tables: meta.marginTables.map((row) => row.value !== null),
          collateral: collateralRows.map((row) => row.value !== null),
        },
        universe: meta.universe.map((row) =>
          fields(row.raw, [
            'name',
            'szDecimals',
            'maxLeverage',
            'marginTableId',
            'marginMode',
            'onlyIsolated',
            'isDelisted',
            'growthMode',
            'deployerFeeScale',
          ]),
        ),
        marginTables: Array.isArray(meta.raw.marginTables)
          ? meta.raw.marginTables.map((entry: unknown) =>
              Array.isArray(entry)
                ? [
                    entry[0],
                    {
                      marginTiers: Array.isArray(object(entry[1]).marginTiers)
                        ? (object(entry[1]).marginTiers as unknown[]).map((tier) =>
                            fields(tier, ['lowerBound', 'maxLeverage']),
                          )
                        : object(entry[1]).marginTiers,
                    },
                  ]
                : entry,
            )
          : meta.raw.marginTables,
        collateralToken: meta.raw.collateralToken,
        collateral: collateralRows.map((row) =>
          fields(row.raw, [
            'index',
            'name',
            'szDecimals',
            'weiDecimals',
            'tokenId',
            'isCanonical',
            'evmContract',
          ]),
        ),
      });

      for (const [index, row] of meta.universe.entries()) {
        const raw = object(row.raw);
        const coin = raw.name;
        if (
          typeof coin !== 'string' ||
          !coin ||
          (source.dex ? !coin.startsWith(source.dex + ':') : coin.includes(':'))
        )
          continue;
        const symbol = source.dex ? coin.slice(source.dex.length + 1) : coin;
        if (!symbol || symbol.includes(':')) continue;
        const key: MarketKey = { network: 'mainnet', dex: source.dex, coin };
        const reasons: string[] = [];
        if (dexIndex === null) reasons.push('DEX_INDEX_UNRESOLVED');
        if (index >= 10000) reasons.push('UNIVERSE_INDEX_OUT_OF_RANGE');
        if (names.filter((name) => name === coin).length !== 1) reasons.push('DUPLICATE_COIN');
        if (!row.value) reasons.push('INVALID_ASSET_FIELDS');
        if (meta.issues.length) reasons.push('INVALID_META_RULES');
        if (meta.collateralToken === null || !collateral) reasons.push('COLLATERAL_UNRESOLVED');
        const table = resolveTable(meta, row.value?.marginTableId);
        if (!table) reasons.push('MARGIN_TABLE_UNRESOLVED');
        if (table && row.value && row.value.maxLeverage > table.tiers[0]!.maxLeverage)
          reasons.push('CONFLICTING_MAX_LEVERAGE');
        const invalid = reasons.length > 0;
        const mode = normalizeMarginMode(row.value ?? {});
        if (mode.reason) reasons.push(mode.reason);
        if (raw.isDelisted === true) reasons.push('DELISTED');
        const record: MarketRecord = {
          key,
          symbol,
          dexIndex,
          indexInMeta: index,
          assetId: invalid ? null : source.dex === '' ? index : 100000 + dexIndex! * 10000 + index,
          discovery: invalid ? 'invalid' : 'found',
          metadataHealth: invalid ? 'unavailable' : reasons.length ? 'degraded' : 'available',
          protocolStatus: raw.isDelisted === true ? 'delisted' : 'unknown',
          protocolEvidence:
            raw.isDelisted === true
              ? { field: 'isDelisted', receivedAtMs: source.receivedAtMs }
              : null,
          applicationCapability: 'read_only',
          reasons,
          szDecimals: row.value?.szDecimals ?? null,
          maxLeverage: row.value?.maxLeverage ?? null,
          marginTableId: row.value?.marginTableId ?? null,
          marginMode: mode.mode,
          marginTable: table,
          collateralToken: meta.collateralToken,
          collateral: collateral
            ? {
                index: collateral.index,
                name: collateral.name,
                szDecimals: collateral.szDecimals,
                weiDecimals: collateral.weiDecimals,
              }
            : null,
          raw: row.raw,
        };
        // Duplicate keys remain visibly invalid and are never mapped to either row's quote.
        markets.set(marketKeyId(key), freeze(record));
        const pair = source.response.type === 'metaAndAssetCtxs' ? source.response.data : null;
        const ctx = !invalid && pair?.aligned ? (pair.contexts[index] ?? null) : null;
        contexts.set(
          marketKeyId(key),
          freeze({
            key,
            receivedAtMs: source.receivedAtMs,
            sourceEventAtMs: null,
            state: ctx ? (ctx.issues.length ? 'degraded' : 'available') : 'unavailable',
            reason: invalid
              ? 'INVALID_MARKET'
              : !pair
                ? 'CONTEXT_NOT_REQUESTED'
                : !pair.aligned
                  ? 'CONTEXT_LENGTH_MISMATCH'
                  : null,
            data: ctx,
          }),
        );
      }
    }

    for (const symbol of S1_MARKET_CANDIDATES) {
      const key: MarketKey = { network: 'mainnet', dex: 'xyz', coin: `xyz:${symbol}` };
      if (markets.has(marketKeyId(key))) continue;
      const sources = snapshot.sources.filter((source) => source.dex === 'xyz');
      const listed = dexSlots.some((row) => row?.value?.name === 'xyz');
      const ambiguous = sources.some((source) =>
        metadata(source).universe.some((row) => {
          const name = object(row.raw).name;
          return typeof name !== 'string' || !/^xyz:[^:]+$/.test(name);
        }),
      );
      const invalidDexList = dexSlots.some((row) => row !== null && row.value === null);
      const reason = !listed
        ? invalidDexList
          ? 'DEX_LIST_INVALID'
          : 'DEX_NOT_FOUND'
        : !sources.length
          ? 'METADATA_NOT_LOADED'
          : ambiguous
            ? 'UNIDENTIFIABLE_METADATA_ROW'
            : 'CANDIDATE_NOT_FOUND';
      markets.set(
        marketKeyId(key),
        freeze({
          key,
          symbol,
          dexIndex: null,
          indexInMeta: null,
          assetId: null,
          discovery:
            reason === 'DEX_NOT_FOUND' || reason === 'CANDIDATE_NOT_FOUND' ? 'missing' : 'invalid',
          metadataHealth: 'unavailable',
          protocolStatus: 'unknown',
          protocolEvidence: null,
          applicationCapability: 'read_only',
          reasons: [reason],
          szDecimals: null,
          maxLeverage: null,
          marginTableId: null,
          marginMode: 'unknown',
          marginTable: null,
          collateralToken: null,
          collateral: null,
          raw: null,
        }),
      );
    }

    const payload = canonical({
      version: 1,
      network: 'mainnet',
      dexSlots: dexSlots.map((row) => (row === null ? null : fields(row.raw, ['name']))),
      sources: revisionSources.sort((a, b) =>
        canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0,
      ),
    });
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(payload),
    );
    const revision =
      'sha256:' +
      [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return new MarketRegistry(revision, markets, contexts);
  }

  get(key: MarketKey): MarketRecord | null {
    return this.#markets.get(marketKeyId(key)) ?? null;
  }
  entries(): readonly MarketRecord[] {
    return Object.freeze([...this.#markets.values()]);
  }
  candidates(): readonly MarketRecord[] {
    return Object.freeze(S1_MARKET_CANDIDATES.map((symbol) => this.resolveRoute('xyz', symbol)!));
  }
  /** Route lookup searches discovered identities; never generates a protocol coin from input. */
  resolveRoute(dex: string, symbol: string): MarketRecord | null {
    return (
      this.entries().find((market) => market.key.dex === dex && market.symbol === symbol) ?? null
    );
  }
  context(key: MarketKey): MarketContext | null {
    return this.#contexts.get(marketKeyId(key)) ?? null;
  }
  reference(key: MarketKey): MarketReference | null {
    const record = this.get(key);
    return record?.discovery === 'found'
      ? freeze({ key: record.key, revision: this.revision })
      : null;
  }
}

/** Derived observations are revision-bound. Old references never resolve after a rule change. */
export class MarketRegistryStore<T = unknown> {
  #current: MarketRegistry;
  readonly #derived = new Map<string, T>();
  constructor(registry: MarketRegistry) {
    this.#current = registry;
  }
  get current(): MarketRegistry {
    return this.#current;
  }
  replace(registry: MarketRegistry) {
    const changed = registry.revision !== this.#current.revision;
    const invalidatedMarketKeys = changed
      ? this.#current.entries().map((market) => marketKeyId(market.key))
      : [];
    if (changed) this.#derived.clear();
    this.#current = registry;
    return { changed, invalidatedMarketKeys };
  }
  resolve(reference: MarketReference): MarketRecord | null {
    return reference.revision === this.#current.revision ? this.#current.get(reference.key) : null;
  }
  setDerived(reference: MarketReference, value: T): boolean {
    if (this.resolve(reference)?.discovery !== 'found') return false;
    this.#derived.set(marketKeyId(reference.key), value);
    return true;
  }
  getDerived(reference: MarketReference): T | undefined {
    return this.resolve(reference) ? this.#derived.get(marketKeyId(reference.key)) : undefined;
  }
}
