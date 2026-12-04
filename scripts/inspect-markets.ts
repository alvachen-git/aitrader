import { registryFromCapture } from './fixture-integrity';

const args = process.argv.slice(2);
if (args.length > 1 || args[0]?.startsWith('--'))
  throw new Error(
    'Usage: ./pnpmw inspect:markets [capture-directory]. Offline only; sample explicitly with capture:public.',
  );
const directory = args[0] ?? 'tests/fixtures/public/2026-11-29T10-41-25-070Z-e5328df2';
const { registry, records } = await registryFromCapture(directory);
const summaries = registry.candidates().map((market) => ({
  coin: market.key.coin,
  discovery: market.discovery,
  assetId: market.assetId,
  dexIndex: market.dexIndex,
  indexInMeta: market.indexInMeta,
  szDecimals: market.szDecimals,
  maxLeverage: market.maxLeverage,
  marginMode: market.marginMode,
  marginTableId: market.marginTableId,
  marginTableSource: market.marginTable?.source ?? null,
  collateral: market.collateral,
  protocolStatus: market.protocolStatus,
  reasons: market.reasons,
  context: registry.context(market.key),
}));
console.log(
  JSON.stringify(
    {
      workPackage: 'S1-02',
      mode: 'offline-recorded-evidence',
      directory,
      network: 'mainnet',
      capability: 'read_only',
      validatedResponses: records.length,
      revision: registry.revision,
      note: 'Historical sample, not live prices or trading permission. Last is not derived from metadata. Account and WS testing are not included.',
      markets: summaries,
    },
    null,
    2,
  ),
);
if (
  summaries.some(
    (market) =>
      market.discovery !== 'found' ||
      market.context?.state !== 'available' ||
      market.protocolStatus === 'delisted',
  )
)
  process.exitCode = 1;
