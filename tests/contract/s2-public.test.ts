import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { testnetCacheKey } from '../../packages/execution-domain/src';
import { decodeTestnetBook, TestnetRegistry } from '../../packages/execution-client/src';
import { loadTestnetCaptures, testnetMetadata } from '../helpers/testnet';

describe('S2 testnet captures and registry', () => {
  it.each([
    [{}, 'unspecified'],
    [{ onlyIsolated: true }, 'isolated_only'],
    [{ marginMode: 'noCross' }, 'isolated_only'],
    [{ marginMode: 'strictIsolated' }, 'strict_isolated'],
    [{ marginMode: 'futureMode' }, 'unknown'],
    [{ marginMode: 'default' }, 'unknown'],
    [{ marginMode: 'noCross', onlyIsolated: false }, 'unknown'],
  ])(
    'preserves raw margin restrictions without guessing from fallback strings %#',
    async (fields, expected) => {
      const input = await testnetMetadata();
      const meta = input.find((s) => s.request.type === 'meta' && s.request.dex === 'xyz')!
        .data as { universe: Record<string, unknown>[] };
      const row = meta.universe.find((asset) => asset.name === 'xyz:NVDA')!;
      delete row.marginMode;
      delete row.onlyIsolated;
      Object.assign(row, fields);
      const registry = await TestnetRegistry.create(input);
      expect(
        registry.resolve({ network: 'testnet', dex: 'xyz', coin: 'xyz:NVDA' }).marginConstraint,
      ).toBe(expected);
    },
  );
  it('validates all eight original bodies against immutable manifests', async () => {
    const captures = await loadTestnetCaptures();
    expect(captures).toHaveLength(8);
    for (const capture of captures) {
      const bytes = await readFile(capture.path);
      expect(bytes.length).toBe(capture.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(capture.sha256);
      if (capture.snapshot.request.type === 'l2Book')
        expect(
          decodeTestnetBook(capture.snapshot.data, capture.snapshot.request.coin),
        ).not.toBeNull();
    }
  });
  it('derives testnet XYZ slot 65 and all universe indices, collateral and isolated mode', async () => {
    const registry = await TestnetRegistry.create(await testnetMetadata());
    expect(registry.markets).toHaveLength(4);
    expect(
      registry.resolve({ network: 'testnet', dex: 'xyz', coin: 'xyz:NVDA' }).reference.assetId,
    ).toBe(750002);
    expect(
      registry.resolve({ network: 'testnet', dex: 'xyz', coin: 'xyz:TSLA' }).reference.assetId,
    ).toBe(750001);
    expect(registry.resolve({ network: 'testnet', dex: 'xyz', coin: 'xyz:AMD' })).toMatchObject({
      reference: { assetId: 750014 },
      onlyIsolated: true,
      marginMode: 'noCross',
      collateral: { name: 'USDC', index: 0 },
    });
    const snapshots = await testnetMetadata();
    const native = snapshots.find((s) => s.request.type === 'meta' && s.request.dex === '')!
      .data as { universe: { name: string }[] };
    expect(registry.resolve({ network: 'testnet', dex: '', coin: 'BTC' }).reference.assetId).toBe(
      native.universe.findIndex((v) => v.name === 'BTC'),
    );
  });
  it('invalidates references on DEX reorder, rules, collateral or universe changes', async () => {
    const original = await testnetMetadata();
    const first = await TestnetRegistry.create(original);
    const old = first.resolve({ network: 'testnet', dex: 'xyz', coin: 'xyz:NVDA' }).reference;
    for (const change of ['dex', 'rules', 'universe', 'collateral']) {
      const input = structuredClone(original);
      const dex = input.find((s) => s.request.type === 'perpDexs')!.data as ({
        name: string;
      } | null)[];
      const meta = input.find((s) => s.request.type === 'meta' && s.request.dex === 'xyz')!
        .data as { universe: { name: string; maxLeverage: number }[] };
      const spot = input.find((s) => s.request.type === 'spotMeta')!.data as {
        tokens: { index: number; tokenId: string }[];
      };
      if (change === 'dex') dex.splice(1, 0, null);
      if (change === 'rules') meta.universe[2]!.maxLeverage = 5;
      if (change === 'universe')
        [meta.universe[1], meta.universe[2]] = [meta.universe[2]!, meta.universe[1]!];
      if (change === 'collateral') spot.tokens[0]!.tokenId = 'different-token';
      const next = await TestnetRegistry.create(input);
      expect(next.revision).not.toBe(first.revision);
      expect(() => next.assertCurrent(old)).toThrow('STALE_MARKET_REFERENCE');
      expect(testnetCacheKey(next.resolve(old.key).reference)).not.toBe(testnetCacheKey(old));
      if (change === 'dex') expect(next.resolve(old.key).reference.assetId).toBe(760002);
    }
  });
  it('has stable hashes across receipt time and object-key ordering; immutable references', async () => {
    const input = await testnetMetadata();
    const first = await TestnetRegistry.create(input);
    const second = await TestnetRegistry.create(
      input.map((s) => ({ ...s, receivedAtMs: s.receivedAtMs + 1000 })),
    );
    expect(first.revision).toBe(second.revision);
    expect(Object.isFrozen(first.markets[0]!.reference.key)).toBe(true);
    expect(first.assertCurrent(first.markets[0]!.reference)).toBe(first.markets[0]);
  });
  it('rejects cross-network provenance and references at runtime', async () => {
    const input = await testnetMetadata();
    const registry = await TestnetRegistry.create(input);
    for (const key of ['network', 'endpoint'] as const) {
      const copy = structuredClone(input);
      Object.assign(copy[0]!, {
        [key]: key === 'network' ? 'mainnet' : 'https://api.hyperliquid.xyz/info',
      });
      await expect(TestnetRegistry.create(copy)).rejects.toThrow();
    }
    const ref = registry.markets[0]!.reference;
    expect(() =>
      testnetCacheKey({ ...ref, key: { ...ref.key, network: 'mainnet' as 'testnet' } }),
    ).toThrow();
    expect(() => registry.resolve({ network: 'testnet', dex: '', coin: 'xyz:NVDA' })).toThrow();
    expect(() => registry.assertCurrent({ ...ref, assetId: ref.assetId + 1 })).toThrow(
      'STALE_MARKET_REFERENCE',
    );
  });
  it.each([
    'duplicateSource',
    'duplicateDex',
    'duplicateCoin',
    'badRow',
    'missingCollateral',
    'duplicateCollateral',
  ])('fails closed on %s', async (kind) => {
    const input = await testnetMetadata();
    const slots = input.find((s) => s.request.type === 'perpDexs')!.data as unknown[];
    const meta = input.find((s) => s.request.type === 'meta' && s.request.dex === 'xyz')!.data as {
      universe: unknown[];
    };
    const spot = input.find((s) => s.request.type === 'spotMeta')!.data as {
      tokens: { index: number }[];
    };
    if (kind === 'duplicateSource') input[0] = structuredClone(input[1]!);
    if (kind === 'duplicateDex') slots.push({ name: 'xyz' });
    if (kind === 'duplicateCoin') meta.universe.push(structuredClone(meta.universe[1]));
    if (kind === 'badRow') meta.universe[0] = null;
    if (kind === 'missingCollateral') spot.tokens = spot.tokens.filter((v) => v.index !== 0);
    if (kind === 'duplicateCollateral') spot.tokens.push(structuredClone(spot.tokens[0]!));
    await expect(TestnetRegistry.create(input)).rejects.toThrow();
  });
  it('keeps absent/one-sided/empty books explicit and rejects crossed, unsorted or wrong-coin data', () => {
    const level = { px: '100', sz: '1', n: 1 };
    expect(decodeTestnetBook(null, 'BTC')).toBeNull();
    expect(
      decodeTestnetBook({ coin: 'BTC', time: 1, levels: [[level], []] }, 'BTC')?.levels[1],
    ).toEqual([]);
    expect(decodeTestnetBook({ coin: 'BTC', time: 1, levels: [[], []] }, 'BTC')?.levels).toEqual([
      [],
      [],
    ]);
    for (const levels of [
      [[level], [level]],
      [[level, { ...level, px: '101' }], []],
    ])
      expect(() => decodeTestnetBook({ coin: 'BTC', time: 1, levels }, 'BTC')).toThrow();
    expect(() => decodeTestnetBook({ coin: 'xyz:NVDA', time: 1, levels: [[], []] }, 'BTC')).toThrow(
      'WRONG_MARKET',
    );
  });
});
