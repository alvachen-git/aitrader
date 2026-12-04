import { describe, expect, it } from 'vitest';
import { marketKeyId, normalizeMarginMode } from '../../packages/domain/src';
import {
  MarketRegistry,
  MarketRegistryStore,
  decodePublicResponse,
  type RegistrySource,
} from '../../packages/hyperliquid-adapter/src';
import synthetic from '../fixtures/synthetic/market-registry.json';

const key = { network: 'mainnet', dex: 'xyz', coin: 'xyz:NVDA' } as const;

async function registry(
  options: {
    dexs?: unknown;
    spot?: unknown;
    xyz?: unknown;
    contexts?: unknown[];
    other?: boolean;
    metaOnly?: boolean;
    noSources?: boolean;
    time?: number;
  } = {},
) {
  const xyz = options.xyz ?? synthetic.xyz;
  const dexs = decodePublicResponse({ type: 'perpDexs' }, options.dexs ?? synthetic.perpDexs);
  const spot = decodePublicResponse({ type: 'spotMeta' }, options.spot ?? synthetic.spotMeta);
  const response = options.metaOnly
    ? decodePublicResponse({ type: 'meta', dex: 'xyz' }, xyz)
    : decodePublicResponse({ type: 'metaAndAssetCtxs', dex: 'xyz' }, [
        xyz,
        options.contexts ?? Array.from({ length: 4 }, () => synthetic.context),
      ]);
  if (
    dexs.type !== 'perpDexs' ||
    spot.type !== 'spotMeta' ||
    (response.type !== 'meta' && response.type !== 'metaAndAssetCtxs')
  )
    throw new Error('Unexpected fixture response');
  const sources: RegistrySource[] = options.noSources
    ? []
    : [{ dex: 'xyz', receivedAtMs: options.time ?? 1000, response }];
  if (options.other) {
    // Synthetic DEXs only exercise pure mapping; HTTP policy still rejects other DEXs.
    for (const [dex, meta, markPx] of [
      ['other', synthetic.other, '999'],
      ['', synthetic.native, '777'],
    ] as const) {
      const result = decodePublicResponse({ type: 'metaAndAssetCtxs', dex: '' }, [
        meta,
        [{ ...synthetic.context, markPx }],
      ]);
      if (result.type !== 'metaAndAssetCtxs') throw new Error('Wrong fixture type');
      sources.push({ dex, receivedAtMs: 1000, response: result });
    }
  }
  return MarketRegistry.create({ perpDexs: dexs, spotMeta: spot, sources });
}

describe('MarketRegistry identity and rules (synthetic)', () => {
  it('retains null DEX slots, unselected assets and explicit token indices', async () => {
    const result = await registry();
    expect(result.get(key)).toMatchObject({
      dexIndex: 2,
      indexInMeta: 1,
      assetId: 120001,
      discovery: 'found',
      collateralToken: 7,
      collateral: { name: 'TEST', index: 7 },
      marginTable: { source: 'implicit_id', tiers: [{ lowerBound: '0', maxLeverage: 10 }] },
      marginMode: 'isolated_only',
      protocolStatus: 'unknown',
      applicationCapability: 'read_only',
    });
    expect(result.resolveRoute('xyz', 'AMD')?.marginTable).toMatchObject({
      source: 'explicit',
      tiers: [
        { lowerBound: '0.0', maxLeverage: 10 },
        { lowerBound: '10000.0', maxLeverage: 5 },
      ],
    });
    expect(result.candidates().map((market) => market.symbol)).toEqual(['NVDA', 'TSLA', 'AMD']);
  });

  it('isolates same symbols by DEX across keys, routes and contexts, including native ID', async () => {
    const result = await registry({ other: true });
    const xyz = result.resolveRoute('xyz', 'NVDA')!;
    const other = result.resolveRoute('other', 'NVDA')!;
    const native = result.resolveRoute('', 'NVDA')!;
    expect([xyz.assetId, other.assetId, native.assetId]).toEqual([120001, 130000, 0]);
    expect(new Set([xyz, other, native].map((market) => marketKeyId(market.key))).size).toBe(3);
    expect(
      [xyz, other, native].map((market) => result.context(market.key)?.data?.values.markPx),
    ).toEqual(['123.000000000000000001', '999', '777']);
    expect(result.resolveRoute('xyz', 'other:NVDA')).toBeNull();
    expect(result.resolveRoute('unknown', 'NVDA')).toBeNull();
    expect(result.resolveRoute('xyz', '%4eVDA')).toBeNull();
    expect(result.get({ ...key, network: 'testnet' } as unknown as typeof key)).toBeNull();
  });

  it('retains invalid/unknown rows in their slots without shifting later IDs', async () => {
    const xyz = { ...synthetic.xyz, universe: [null, ...synthetic.xyz.universe] };
    const result = await registry({
      xyz,
      contexts: Array.from({ length: 5 }, () => synthetic.context),
    });
    expect(result.get(key)?.assetId).toBe(120002);
    expect(result.resolveRoute('xyz', 'AMD')?.assetId).toBe(120004);
  });

  it.each([
    [
      'missing candidate',
      { ...synthetic.xyz, universe: synthetic.xyz.universe.filter((row) => row.name !== key.coin) },
      'missing',
      'CANDIDATE_NOT_FOUND',
    ],
    [
      'invalid candidate',
      {
        ...synthetic.xyz,
        universe: synthetic.xyz.universe.map((row) =>
          row.name === key.coin ? { ...row, szDecimals: '3' } : row,
        ),
      },
      'invalid',
      'INVALID_ASSET_FIELDS',
    ],
    [
      'unnamed candidate',
      {
        ...synthetic.xyz,
        universe: synthetic.xyz.universe.map((row) =>
          row.name === key.coin ? { ...row, name: null } : row,
        ),
      },
      'invalid',
      'UNIDENTIFIABLE_METADATA_ROW',
    ],
    [
      'duplicate coin',
      { ...synthetic.xyz, universe: [...synthetic.xyz.universe, synthetic.xyz.universe[1]] },
      'invalid',
      'DUPLICATE_COIN',
    ],
    [
      'missing collateral index',
      { ...synthetic.xyz, collateralToken: undefined },
      'invalid',
      'COLLATERAL_UNRESOLVED',
    ],
    [
      'unresolved collateral',
      { ...synthetic.xyz, collateralToken: 999 },
      'invalid',
      'COLLATERAL_UNRESOLVED',
    ],
    [
      'invalid margin tables',
      { ...synthetic.xyz, marginTables: {} },
      'invalid',
      'INVALID_META_RULES',
    ],
  ])('reports %s without hiding the candidate', async (_name, xyz, discovery, reason) => {
    const result = await registry({ xyz });
    expect(result.candidates()).toHaveLength(3);
    expect(result.get(key)).toMatchObject({ discovery, assetId: null });
    expect(result.get(key)?.reasons).toContain(reason);
    expect(result.context(key)?.data ?? null).toBeNull();
  });

  it('keeps delisted identities and raw data for later account rendering', async () => {
    const xyz = {
      ...synthetic.xyz,
      universe: synthetic.xyz.universe.map((row) =>
        row.name === key.coin ? { ...row, isDelisted: true } : row,
      ),
    };
    const result = await registry({ xyz });
    expect(result.get(key)).toMatchObject({
      discovery: 'found',
      assetId: 120001,
      metadataHealth: 'degraded',
      protocolStatus: 'delisted',
      protocolEvidence: { field: 'isDelisted', receivedAtMs: 1000 },
      raw: { name: key.coin, isDelisted: true },
    });
    expect(result.get(key)?.reasons).toContain('DELISTED');
  });

  it.each([
    ['missing xyz', [null, { name: 'other' }], 'DEX_INDEX_UNRESOLVED'],
    ['duplicate xyz', [null, { name: 'xyz' }, { name: 'xyz' }], 'DEX_INDEX_UNRESOLVED'],
    ['invalid first slot', [{ name: 'xyz' }], 'DEX_INDEX_UNRESOLVED'],
  ])('refuses an ambiguous identity: %s', async (_name, dexs, reason) => {
    const result = await registry({ dexs });
    expect(result.get(key)?.assetId).toBeNull();
    expect(result.get(key)?.reasons).toContain(reason);
  });

  it('distinguishes a missing DEX from metadata not loaded', async () => {
    expect((await registry({ dexs: [null], noSources: true })).get(key)?.reasons).toEqual([
      'DEX_NOT_FOUND',
    ]);
    expect((await registry({ noSources: true })).get(key)?.reasons).toEqual([
      'METADATA_NOT_LOADED',
    ]);
    expect((await registry({ dexs: [null, { name: 4 }], noSources: true })).get(key)).toMatchObject(
      { discovery: 'invalid', reasons: ['DEX_LIST_INVALID'] },
    );
  });

  it('rejects duplicate token indices including a malformed duplicate', async () => {
    const result = await registry({
      spot: { ...synthetic.spotMeta, tokens: [...synthetic.spotMeta.tokens, { index: 7 }] },
    });
    expect(result.get(key)?.collateral).toBeNull();
    expect(result.get(key)?.reasons).toContain('COLLATERAL_UNRESOLVED');
  });

  it.each([
    ['missing table', []],
    ['duplicate table', [...synthetic.xyz.marginTables, ...synthetic.xyz.marginTables]],
    ['nonzero start', [[51, { marginTiers: [{ lowerBound: '1', maxLeverage: 10 }] }]]],
    [
      'decreasing bound',
      [
        [
          51,
          {
            marginTiers: [
              { lowerBound: '0', maxLeverage: 10 },
              { lowerBound: '0', maxLeverage: 5 },
            ],
          },
        ],
      ],
    ],
    [
      'increasing leverage',
      [
        [
          51,
          {
            marginTiers: [
              { lowerBound: '0', maxLeverage: 5 },
              { lowerBound: '1', maxLeverage: 10 },
            ],
          },
        ],
      ],
    ],
  ])('degrades an unresolved explicit margin table: %s', async (_name, marginTables) => {
    const result = await registry({ xyz: { ...synthetic.xyz, marginTables } });
    expect(result.resolveRoute('xyz', 'AMD')?.reasons).toContain('MARGIN_TABLE_UNRESOLVED');
    expect(result.get(key)?.discovery).toBe('found');
  });

  it('rejects a conflicting implicit tier rather than silently preferring it', async () => {
    const result = await registry({
      xyz: {
        ...synthetic.xyz,
        marginTables: [[10, { marginTiers: [{ lowerBound: '0', maxLeverage: 5 }] }]],
      },
    });
    expect(result.get(key)?.reasons).toContain('MARGIN_TABLE_UNRESOLVED');
  });

  it.each([
    [{}, 'unknown', 'MARGIN_MODE_NOT_SPECIFIED'],
    [{ onlyIsolated: false }, 'unknown', 'MARGIN_MODE_NOT_SPECIFIED'],
    [{ onlyIsolated: true }, 'isolated_only', null],
    [{ marginMode: 'noCross' }, 'isolated_only', null],
    [{ marginMode: 'strictIsolated', onlyIsolated: true }, 'strict_isolated', null],
    [{ marginMode: 'noCross', onlyIsolated: false }, 'unknown', 'CONFLICTING_MARGIN_MODE'],
    [{ marginMode: 'future', onlyIsolated: true }, 'unknown', 'UNKNOWN_MARGIN_MODE'],
  ])('preserves conservative margin semantics for %j', (raw, mode, reason) => {
    expect(normalizeMarginMode(raw)).toEqual({ mode, reason });
  });
});

describe('revision, mapping and source boundaries', () => {
  it('changes revision when previously valid rules become structurally invalid', async () => {
    const first = await registry();
    const next = await registry({
      xyz: {
        ...synthetic.xyz,
        marginTables: synthetic.xyz.marginTables.map((row) => [...row, 'unexpected tuple item']),
      },
    });
    expect(next.resolveRoute('xyz', 'AMD')?.discovery).toBe('invalid');
    expect(next.revision).not.toBe(first.revision);
    const store = new MarketRegistryStore(first);
    const ref = first.reference(first.resolveRoute('xyz', 'AMD')!.key)!;
    store.setDerived(ref, 'previous rules');
    expect(store.replace(next).changed).toBe(true);
    expect(store.resolve(ref)).toBeNull();
    expect(store.getDerived(ref)).toBeUndefined();
  });

  it('does not let a non-rule description invalidate a margin table', async () => {
    const xyz = structuredClone(synthetic.xyz);
    Object.assign(xyz.marginTables[0]![1]!, { description: { future: 'label' } });
    const next = await registry({ xyz });
    expect(next.resolveRoute('xyz', 'AMD')?.discovery).toBe('found');
    expect(next.revision).toBe((await registry()).revision);
  });
  it('invalidates old references and derived values when universe order changes', async () => {
    const first = await registry();
    const ref = first.reference(key)!;
    const store = new MarketRegistryStore<number>(first);
    expect(store.setDerived(ref, 42)).toBe(true);
    const next = await registry({
      xyz: { ...synthetic.xyz, universe: [...synthetic.xyz.universe].reverse() },
    });
    expect(next.get(key)?.assetId).toBe(120002);
    expect(store.replace(next)).toMatchObject({
      changed: true,
      invalidatedMarketKeys: expect.arrayContaining([marketKeyId(key)]),
    });
    expect(store.resolve(ref)).toBeNull();
    expect(store.getDerived(ref)).toBeUndefined();
    expect(store.setDerived(ref, 99)).toBe(false);
    expect(store.getDerived(next.reference(key)!)).toBeUndefined();
  });

  it.each([
    'dex-order',
    'size',
    'max-leverage',
    'margin-mode',
    'delisting',
    'margin-table',
    'collateral',
    'token-name',
  ])('changes revision for %s', async (change) => {
    const xyz = structuredClone(synthetic.xyz);
    const spot = structuredClone(synthetic.spotMeta);
    let dexs: unknown = synthetic.perpDexs;
    switch (change) {
      case 'dex-order':
        dexs = [null, { name: 'xyz' }, null, { name: 'other' }];
        break;
      case 'size':
        Object.assign(xyz.universe[1]!, { szDecimals: 2 });
        break;
      case 'max-leverage':
        Object.assign(xyz.universe[1]!, { maxLeverage: 5 });
        break;
      case 'margin-mode':
        Object.assign(xyz.universe[1]!, { marginMode: 'strictIsolated' });
        break;
      case 'delisting':
        Object.assign(xyz.universe[1]!, { isDelisted: true });
        break;
      case 'margin-table':
        xyz.marginTables = [];
        break;
      case 'collateral':
        xyz.collateralToken = 0;
        break;
      case 'token-name':
        spot.tokens[0]!.name = 'CHANGED';
        break;
    }
    expect((await registry({ xyz, spot, dexs })).revision).not.toBe((await registry()).revision);
  });

  it('excludes quotes, receipt clocks, table descriptions, unrelated tokens and object key order', async () => {
    const first = await registry();
    const ref = first.reference(key)!;
    const store = new MarketRegistryStore(first);
    store.setDerived(ref, 'cached');
    const xyz = structuredClone(synthetic.xyz);
    Object.assign(xyz.marginTables[0]![1]!, { description: 'another label' });
    const reordered = Object.fromEntries(Object.entries(xyz).reverse());
    const next = await registry({
      xyz: reordered,
      time: 99999,
      contexts: Array.from({ length: 4 }, () => ({
        ...synthetic.context,
        markPx: '456',
        funding: '0.2',
      })),
      spot: { ...synthetic.spotMeta, tokens: [...synthetic.spotMeta.tokens].reverse() },
    });
    expect(next.revision).toBe(first.revision);
    expect(store.replace(next).changed).toBe(false);
    expect(store.getDerived(ref)).toBe('cached');
    expect(store.current.context(key)?.data?.values.markPx).toBe('456');
  });

  it('never attaches a shorter context array or substitutes Last from metadata', async () => {
    const result = await registry({ contexts: [synthetic.context] });
    expect(result.get(key)?.assetId).toBe(120001);
    expect(result.context(key)).toMatchObject({
      state: 'unavailable',
      reason: 'CONTEXT_LENGTH_MISMATCH',
      sourceEventAtMs: null,
      data: null,
    });
    const normal = await registry();
    expect(normal.context(key)?.data?.values).not.toHaveProperty('lastPx');
    expect((await registry({ metaOnly: true })).context(key)?.reason).toBe('CONTEXT_NOT_REQUESTED');
  });

  it('retains other valid fields when oracle is missing and mark is malformed', async () => {
    const contexts = Array.from({ length: 4 }, () => ({
      ...synthetic.context,
      oraclePx: null,
      markPx: 'NaN',
    }));
    const result = await registry({ contexts });
    expect(result.context(key)).toMatchObject({
      state: 'degraded',
      data: { values: { markPx: null, oraclePx: null, funding: '-0.00001' } },
    });
  });

  it('does not allow callers to mutate an established mapping', async () => {
    const result = await registry();
    expect(Object.isFrozen(result.get(key))).toBe(true);
    expect(Object.isFrozen(result.get(key)?.raw)).toBe(true);
    expect(() => Object.assign(result.get(key)!, { assetId: 1 })).toThrow();
  });
});
