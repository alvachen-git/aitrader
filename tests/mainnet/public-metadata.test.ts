import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { TestnetRegistry } from '../../packages/execution-client/src/registry';
import type { TestnetPublicRequest } from '../../packages/execution-client/src/http';

it('parses the recorded live mainnet metadata and derives independent BTC/XYZ asset IDs', async () => {
  const capture = JSON.parse(await readFile('docs/qa/mainnet-v1/public/capture.json', 'utf8')) as {
    capturedAt: string;
    endpoint: string;
    requests: { request: TestnetPublicRequest; data: unknown }[];
  };
  const snapshots = capture.requests
    .filter((r) => ['perpDexs', 'spotMeta', 'meta'].includes(r.request.type))
    .map((r) => ({
      network: 'mainnet' as const,
      endpoint: capture.endpoint,
      request: r.request,
      data: r.data,
      startedAtMs: Date.parse(capture.capturedAt),
      receivedAtMs: Date.parse(capture.capturedAt),
    }));
  const registry = await TestnetRegistry.create(snapshots);
  for (const [coin, dex] of [
    ['BTC', ''],
    ['xyz:NVDA', 'xyz'],
  ] as const) {
    const market = registry.resolve({ network: 'mainnet', dex: dex!, coin: coin! });
    expect(market.reference.key.network).toBe('mainnet');
    expect(market.reference.assetId).toBeGreaterThanOrEqual(0);
    expect(market.collateral.name).toBe('USDC');
  }
});

it('decodes actual mainnet public context, book, trades and candle frames', async () => {
  const { decodeTestnetBook } = await import('../../packages/execution-client/src/public');
  const { contextSchema, decodeDisplayCandles, decodeMarketTrades } =
    await import('../../packages/execution-client/src/market-display');
  const capture = JSON.parse(
    await readFile('docs/qa/mainnet-v1/public/market-frames.json', 'utf8'),
  ) as { now: number; frames: { channel: string; data: unknown }[] };
  for (const f of capture.frames) {
    if (f.channel === 'activeAssetCtx')
      expect(contextSchema.safeParse((f.data as { ctx: unknown }).ctx).success).toBe(true);
    if (f.channel === 'l2Book')
      expect(decodeTestnetBook(f.data, 'xyz:NVDA')?.levels[0].length).toBeGreaterThan(0);
    if (f.channel === 'trades')
      expect(decodeMarketTrades(f.data, 'xyz:NVDA', capture.now + 10000).length).toBeGreaterThan(0);
    if (f.channel === 'candle')
      expect(
        decodeDisplayCandles(
          [f.data],
          'xyz:NVDA',
          '1h',
          capture.now - 180 * 3600000,
          capture.now + 10000,
        ),
      ).toHaveLength(1);
  }
});
