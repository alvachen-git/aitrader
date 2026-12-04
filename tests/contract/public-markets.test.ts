import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readVerifiedPublicCapture, registryFromCapture } from '../../scripts/fixture-integrity';

const baseline = 'tests/fixtures/public/2026-11-29T10-41-25-070Z-e5328df2';

it('decodes all nine public response kinds in every hash-verified capture', async () => {
  const root = 'tests/fixtures/public';
  for (const directory of await readdir(root, { withFileTypes: true })) {
    if (!directory.isDirectory()) continue;
    const records = await readVerifiedPublicCapture(join(root, directory.name));
    expect(new Set(records.map((record) => record.response.type)).size).toBe(9);
  }
});

it('discovers three candidates from the recorded mainnet baseline, not hardcoded indices', async () => {
  const { registry } = await registryFromCapture(baseline);
  expect(
    registry
      .candidates()
      .map((market) => [market.key.coin, market.assetId, market.indexInMeta, market.maxLeverage]),
  ).toEqual([
    ['xyz:NVDA', 110002, 2, 10],
    ['xyz:TSLA', 110001, 1, 20],
    ['xyz:AMD', 110014, 14, 10],
  ]);
  for (const market of registry.candidates()) {
    expect(market.discovery).toBe('found');
    expect(market.collateral).toMatchObject({ index: 0, name: 'USDC' });
    expect(market.protocolStatus).toBe('unknown');
    expect(registry.context(market.key)?.state).toBe('available');
  }
  expect(registry.resolveRoute('xyz', 'NVDA')?.marginMode).toBe('unknown');
  expect(registry.resolveRoute('xyz', 'AMD')?.marginMode).toBe('isolated_only');
});

it('does not mix a separate meta response into the paired context mapping', async () => {
  const records = await readVerifiedPublicCapture(baseline);
  const pair = records.find((record) => record.response.type === 'metaAndAssetCtxs')!;
  expect(pair.response.type).toBe('metaAndAssetCtxs');
  if (pair.response.type !== 'metaAndAssetCtxs') throw new Error('Wrong response');
  expect(pair.response.data.aligned).toBe(true);
  const { registry } = await registryFromCapture(baseline);
  for (const market of registry.candidates()) {
    expect(registry.context(market.key)?.data).toEqual(
      pair.response.data.contexts[market.indexInMeta!],
    );
    expect(registry.context(market.key)?.sourceEventAtMs).toBeNull();
    expect(registry.context(market.key)?.receivedAtMs).toBe(Date.parse(pair.receivedAtUtc));
  }
});
