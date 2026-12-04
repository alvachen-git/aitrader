import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ReadOnlyHttpTransport,
  decodePublicResponse,
  type PublicInfoRequest,
} from '../packages/hyperliquid-adapter/src';

if (process.env.CI)
  throw new Error('Live public capture is an explicit local command, never a CI test.');
const collector = new ReadOnlyHttpTransport({ timeoutMs: 15_000 });
const runId =
  new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-') +
  '-' +
  randomUUID().slice(0, 8);
const directory = join('tests/fixtures/public', runId);
await mkdir(directory, { recursive: true });
const endTime = Date.now();
const requests: PublicInfoRequest[] = [
  { type: 'perpDexs' },
  { type: 'meta', dex: 'xyz' },
  { type: 'metaAndAssetCtxs', dex: 'xyz' },
  { type: 'spotMeta' },
  { type: 'perpsAtOpenInterestCap', dex: 'xyz' },
  { type: 'perpDexStatus', dex: 'xyz' },
];
for (const coin of ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'] as const) {
  requests.push(
    { type: 'l2Book', coin },
    { type: 'recentTrades', coin },
    {
      type: 'candleSnapshot',
      req: { coin, interval: '1m', startTime: endTime - 20 * 60_000, endTime },
    },
  );
}
const records: Record<string, unknown>[] = [];
const failures: Record<string, unknown>[] = [];
for (const [index, request] of requests.entries()) {
  try {
    const snapshot = await collector.request('info', request);
    const file = String(index + 1).padStart(2, '0') + '-' + request.type + '.json';
    const bytes = Buffer.from(snapshot.rawText, 'utf8');
    await writeFile(join(directory, file), bytes, { flag: 'wx' });
    records.push({
      file,
      origin: 'live-public-mainnet',
      network: 'mainnet',
      request: snapshot.request,
      endpoint: snapshot.endpoint,
      method: 'POST',
      startedAtUtc: new Date(snapshot.startedAtMs).toISOString(),
      receivedAtUtc: new Date(snapshot.receivedAtMs).toISOString(),
      status: snapshot.status,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      redaction: 'none; public market response, never an account query',
    });
    console.log(file + ': HTTP ' + snapshot.status + ', ' + bytes.length + ' bytes');
    decodePublicResponse(request, snapshot.data);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown capture error';
    failures.push({ request, message });
    console.error(request.type + ': ' + message);
  }
}
await writeFile(
  join(directory, 'manifest.json'),
  JSON.stringify(
    {
      schemaVersion: 1,
      runId,
      kind: 'live-public-mainnet',
      workPackage: 'S1-02',
      nodeVersion: process.version,
      collector: 'scripts/capture-public.ts',
      completedAtUtc: new Date().toISOString(),
      expectedRequests: requests.length,
      records,
      failures,
      limits: 'Single HTTP sampling run. No WS, wallet, account, stability or trading acceptance.',
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
console.log('Saved capture: ' + directory);
if (failures.length) process.exitCode = 1;
