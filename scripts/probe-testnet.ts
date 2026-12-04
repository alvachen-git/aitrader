import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { TESTNET_ENVIRONMENT } from '../packages/execution-domain/src';
import {
  decodeTestnetBook,
  TestnetPublicTransport,
  TestnetRegistry,
  type TestnetSnapshot,
} from '../packages/execution-client/src';

// Public reads only. No parameters for endpoints, accounts, wallets or exchange actions.
if (process.argv.length > 2) throw new Error('This public probe takes no arguments.');
const startedAt = new Date().toISOString();
const directory = `docs/qa/s2/00-01/public/${startedAt.replaceAll(':', '-')}`;
await mkdir(directory, { recursive: true });
const transport = new TestnetPublicTransport();
const snapshots: TestnetSnapshot[] = [];
for (const request of [
  { type: 'perpDexs' },
  { type: 'meta', dex: '' },
  { type: 'meta', dex: 'xyz' },
  { type: 'spotMeta' },
])
  snapshots.push(await transport.request(request));
const registry = await TestnetRegistry.create(snapshots);
const books = [];
for (const market of registry.markets) {
  const snapshot = await transport.request({ type: 'l2Book', coin: market.reference.key.coin });
  snapshots.push(snapshot);
  const book = decodeTestnetBook(snapshot.data, market.reference.key.coin);
  books.push({
    coin: market.reference.key.coin,
    receivedAtMs: snapshot.receivedAtMs,
    sourceAtMs: book?.time ?? null,
    sides: book?.levels.map((levels) => levels.length) ?? null,
  });
}
const files = [];
for (const [index, snapshot] of snapshots.entries()) {
  const file = `response-${index + 1}.json`;
  const body = JSON.stringify(snapshot, null, 2) + '\n';
  await writeFile(directory + '/' + file, body);
  files.push({
    file,
    request: snapshot.request,
    bytes: Buffer.byteLength(body),
    sha256: createHash('sha256').update(body).digest('hex'),
  });
}
const report = {
  kind: 'S2-00-01-public-testnet-probe',
  status: 'PASS',
  startedAt,
  completedAt: new Date().toISOString(),
  environment: TESTNET_ENVIRONMENT,
  registryRevision: registry.revision,
  markets: registry.markets,
  books,
  files,
  publicRequests: snapshots.length,
  accountQueries: 0,
  walletCalls: 0,
  exchangeRequests: 0,
  bodyFormat: 'Validated parsed JSON snapshots, reserialized here; not original HTTP bytes.',
  limitations: 'Single public observation. Not trading or signing acceptance.',
};
await writeFile(directory + '/report.json', JSON.stringify(report, null, 2) + '\n');
console.log(
  JSON.stringify(
    { directory, status: report.status, publicRequests: report.publicRequests, books },
    null,
    2,
  ),
);
