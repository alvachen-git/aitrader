import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { AccountInfoReader, AccountSession } from '../packages/hyperliquid-adapter/src';
import { createAccountSocketFactory } from '../packages/hyperliquid-adapter/src/quotes/socket';
import type { AccountReader } from '../packages/hyperliquid-adapter/src/account/reader';
import { WeightedReadScheduler } from '../packages/hyperliquid-adapter/src/read-scheduler';
import { accountWeight } from '../packages/hyperliquid-adapter/src/s1-reader';
import { parseAccountRequest } from '../packages/hyperliquid-adapter/src/account/schema';

// Explicit finite public probe of the documented zero address. No wallet, no user address input.
if (process.env.CI) throw new Error('Mainnet probe is not a CI test.');
const user = '0x' + '0'.repeat(40);
const runId =
  new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-') +
  '-' +
  randomUUID().slice(0, 8);
const directory = 'docs/qa/s1-04/zero-address/' + runId;
await mkdir(directory, { recursive: true });
const startedAt = Date.now();
const sourceFiles = await Promise.all(
  [
    'scripts/probe-zero-account.ts',
    'packages/hyperliquid-adapter/src/account/schema.ts',
    'packages/hyperliquid-adapter/src/account/reader.ts',
    'packages/hyperliquid-adapter/src/account/protocol.ts',
    'packages/hyperliquid-adapter/src/account/session.ts',
    'packages/hyperliquid-adapter/src/s1-reader.ts',
    'packages/hyperliquid-adapter/src/read-scheduler.ts',
    'packages/hyperliquid-adapter/src/quotes/socket.ts',
    'packages/hyperliquid-adapter/src/quotes/backoff.ts',
    'packages/hyperliquid-adapter/src/http.ts',
    'packages/hyperliquid-adapter/src/policy.ts',
  ].map(async (path) => ({
    path,
    sha256: createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
  })),
);
const events: unknown[] = [];
const reader = new AccountInfoReader();
const observed: AccountReader = {
  async request(request, signal) {
    const evidence = await reader.transport.request('info', request, signal);
    events.push({ kind: 'http', ...evidence });
    // Same decoder as production; retain failed shape evidence without fabricating an empty result.
    const { decodeAccountResponse } =
      await import('../packages/hyperliquid-adapter/src/account/schema');
    const response = decodeAccountResponse(request, evidence.data);
    return {
      network: 'mainnet',
      request,
      receivedAtMs: evidence.receivedAtMs,
      sourceEventAtMs: response.type === 'clearinghouseState' ? response.data.time : null,
      response,
      evidence,
    };
  },
};
const scheduler = new WeightedReadScheduler(
  observed,
  { parse: parseAccountRequest, reserve: accountWeight, actual: accountWeight },
  { maxRetries: 1 },
);
const session = new AccountSession({
  reader: scheduler,
  pollMs: 60_000,
  socketFactory: createAccountSocketFactory({
    trace: (event) => events.push({ kind: 'ws', ...event }),
  }),
});
try {
  session.setAccount(user);
  await new Promise((resolve) => setTimeout(resolve, 20_000));
  events.push({ kind: 'summary', atMs: Date.now(), snapshot: session.getSnapshot() });
  const snapshot = session.getSnapshot();
  console.log(
    JSON.stringify(
      {
        connection: snapshot.connection,
        rawMode: snapshot.sources.mode.data?.raw,
        subscriptions: snapshot.activeSubscriptions,
        metrics: snapshot.metrics,
        sourceErrors: Object.fromEntries(
          Object.entries(snapshot.sources).map(([key, source]) => [key, source.error]),
        ),
      },
      null,
      2,
    ),
  );
} finally {
  session.dispose();
  scheduler.dispose();
}
const payload = events.map((event) => JSON.stringify(event)).join('\n') + '\n';
await writeFile(directory + '/events.ndjson', payload, { flag: 'wx' });
await writeFile(
  directory + '/manifest.json',
  JSON.stringify(
    {
      kind: 'documented-zero-address-probe',
      sourceFiles,
      network: 'mainnet',
      startedAtUtc: new Date(startedAt).toISOString(),
      completedAtUtc: new Date().toISOString(),
      address: user,
      endpoints: ['https://api.hyperliquid.xyz/info', 'wss://api.hyperliquid.xyz/ws'],
      file: 'events.ndjson',
      bytes: Buffer.byteLength(payload),
      sha256: createHash('sha256').update(payload).digest('hex'),
      scope:
        'Documented zero-address shape probe only; zero address is not assumed empty; not a real wallet, Standard or Unified account acceptance.',
      result: 'OBSERVED',
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
console.log('Saved probe: ' + directory);
