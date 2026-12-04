import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import {
  TestnetRegistry,
  type TestnetSnapshot,
} from '../../packages/execution-client/src/registry';
import {
  assertXyzOpening,
  conservativeFeeRate,
  decodeXyzOpening,
} from '../../packages/execution-client/src/xyz-opening';
import { publicRequestSchema } from '../../packages/execution-client/src/http';
import { testnetMetadata } from '../helpers/testnet';
import { addExact, multiplyExact, TESTNET_ENVIRONMENT } from '../../packages/execution-domain/src';
const root = 'docs/qa/s2/xyz-opening/public/20261201T024618Z/';
async function fixture() {
  const raw = async (file: string) => JSON.parse(await readFile(root + file, 'utf8'));
  const metadata = await testnetMetadata();
  metadata.find((s) => s.request.type === 'meta' && s.request.dex === 'xyz')!.data =
    await raw('01-meta.json');
  const registry = await TestnetRegistry.create(metadata);
  const market = registry.resolve({ network: 'testnet', dex: 'xyz', coin: 'xyz:NVDA' });
  const now = Date.now();
  const rows = await Promise.all(
    [
      ['metaAndAssetCtxs', '02-metaAndAssetCtxs.json'],
      ['perpDexLimits', '03-perpDexLimits.json'],
      ['perpsAtOpenInterestCap', '04-perpsAtOpenInterestCap.json'],
    ].map(
      async ([type, file]) =>
        ({
          network: 'testnet',
          endpoint: TESTNET_ENVIRONMENT.infoUrl,
          request: publicRequestSchema.parse({ type, dex: 'xyz' }),
          startedAtMs: now,
          receivedAtMs: now + 1,
          data: await raw(file!),
        }) as TestnetSnapshot,
    ),
  );
  return { registry, market, rows, now };
}
it('decodes the recorded public XYZ contracts and sums ALL DEX markets exactly', async () => {
  const f = await fixture(),
    s = decodeXyzOpening(f.registry, f.market.reference, f.rows);
  expect(s.mark).toBe('213.5');
  expect(s.oracle).toBe('212.87');
  expect(s.coinCap).toBe('400000000.0');
  const ctxs = (f.rows[0]!.data as [unknown, { markPx: string; openInterest: string }[]])[1];
  expect(s.dexOpenInterest).toBe(
    ctxs.reduce((v, c) => addExact(v, multiplyExact(c.markPx, c.openInterest)), '0'),
  );
  expect(() => assertXyzOpening(f.market, s, '0.05', '10.675', f.now)).not.toThrow();
});
it.each(['size', 'coin', 'dex', 'flag'])(
  'blocks %s open-interest cap using worst-case added exposure',
  async (kind) => {
    const f = await fixture(),
      s = decodeXyzOpening(f.registry, f.market.reference, f.rows);
    const limited = {
      ...s,
      ...(kind === 'size' ? { sizeCap: s.openInterest } : {}),
      ...(kind === 'coin' ? { coinCap: multiplyExact(s.openInterest, s.mark) } : {}),
      ...(kind === 'dex' ? { dexCap: s.dexOpenInterest } : {}),
      ...(kind === 'flag' ? { atCap: true } : {}),
    };
    expect(() => assertXyzOpening(f.market, limited, '0.05', '10.675', f.now)).toThrow(
      'XYZ_OPEN_INTEREST_CAP',
    );
  },
);
it.each([15001, -1])('rejects expired/future checks %i', async (elapsed) => {
  const f = await fixture(),
    s = decodeXyzOpening(f.registry, f.market.reference, f.rows);
  expect(() => assertXyzOpening(f.market, s, '0.05', '10.675', f.now + elapsed)).toThrow(
    'XYZ_RULES_STALE',
  );
});
it('blocks stale references and oracle divergence', async () => {
  const f = await fixture(),
    s = decodeXyzOpening(f.registry, f.market.reference, f.rows);
  expect(() =>
    assertXyzOpening(f.market, { ...s, oracle: '400' }, '0.05', '10.675', f.now),
  ).toThrow('XYZ_PRICE_DIVERGENCE');
  expect(() =>
    assertXyzOpening(
      f.market,
      { ...s, reference: { ...s.reference, assetId: s.reference.assetId + 1 } },
      '0.05',
      '10.675',
      f.now,
    ),
  ).toThrow('PREVIEW_CHANGED');
});
it.each([
  'context-count',
  'reordered-meta',
  'fee-change',
  'zero-oracle',
  'missing-cap',
  'duplicate-cap',
  'wrong-dex',
  'duplicate-source',
  'foreign-cap',
])('fails closed for %s public data', async (kind) => {
  const f = await fixture();
  const [meta, ctxs] = f.rows[0]!.data as [
    { universe: { name: string; deployerFeeScale: string }[] },
    { oraclePx: string }[],
  ];
  const limits = f.rows[1]!.data as { coinToOiCap: [string, string][] };
  const index = meta.universe.findIndex((a) => a.name === 'xyz:NVDA');
  if (kind === 'context-count') ctxs.pop();
  if (kind === 'reordered-meta') meta.universe.reverse();
  if (kind === 'fee-change') meta.universe[index]!.deployerFeeScale = '3';
  if (kind === 'zero-oracle') ctxs[index]!.oraclePx = '0';
  if (kind === 'missing-cap')
    limits.coinToOiCap = limits.coinToOiCap.filter(([n]) => n !== 'xyz:NVDA');
  if (kind === 'duplicate-cap') limits.coinToOiCap.push(limits.coinToOiCap[0]!);
  if (kind === 'wrong-dex') f.rows[1]!.request = { type: 'perpDexLimits', dex: '' } as never;
  if (kind === 'duplicate-source') f.rows[2] = f.rows[1]!;
  if (kind === 'foreign-cap') f.rows[2]!.data = ['abc:NVDA'];
  expect(() => decodeXyzOpening(f.registry, f.market.reference, f.rows)).toThrow();
});
it.each([
  ['0', '0.00045'],
  ['0.5', '0.000675'],
  ['1', '0.0009'],
  ['3', '0.0027'],
])('applies fee scale %s without optimistic discounts', async (scale, rate) => {
  const { market } = await fixture();
  expect(conservativeFeeRate({ ...market, deployerFeeScale: scale }, '0.00045', '-0.0001')).toBe(
    rate,
  );
});
it.each([null, '3.1', 'invalid'])('rejects unverified fee scale %s', async (deployerFeeScale) => {
  const { market } = await fixture();
  expect(() => conservativeFeeRate({ ...market, deployerFeeScale }, '0.00045', '0')).toThrow(
    'FEE_RATE_UNVERIFIED',
  );
});
it.each(['metaAndAssetCtxs', 'perpDexLimits', 'perpsAtOpenInterestCap'])(
  'scope-limits the new public %s capability',
  (type) => {
    expect(publicRequestSchema.safeParse({ type, dex: 'xyz' }).success).toBe(true);
    expect(publicRequestSchema.safeParse({ type, dex: '' }).success).toBe(
      type === 'metaAndAssetCtxs',
    );
    for (const request of [
      { type, dex: 'abc' },
      { type, dex: 'xyz', user: '0x1' },
    ])
      expect(publicRequestSchema.safeParse(request).success).toBe(false);
  },
);
