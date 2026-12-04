import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  QuoteSession,
  PublicInfoReader,
  PublicRequestScheduler,
  createQuoteSocketFactory,
  type PublicReader,
  type PublicInfoRequest,
} from '../packages/hyperliquid-adapter/src';

if (process.env.CI)
  throw new Error('Live observation is an explicit local command, not a CI test.');
const { values } = parseArgs({
  options: {
    seconds: { type: 'string', default: '60' },
    exercise: { type: 'boolean', default: false },
  },
});
const seconds = Number(values.seconds);
if (
  !Number.isInteger(seconds) ||
  seconds < 15 ||
  seconds > 3600 ||
  (values.exercise && seconds < 150)
)
  throw new Error('Use --seconds 15..3600; --exercise requires at least 150 seconds.');
const runId =
  new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-') +
  '-' +
  randomUUID().slice(0, 8);
const directory = join('docs/qa/s1-03/observations', runId);
await mkdir(directory, { recursive: true });
const file = join(directory, 'events.ndjson');
const stream = createWriteStream(file, { flags: 'wx' });
const hash = createHash('sha256');
const sourceFiles = await Promise.all(
  [
    'scripts/observe-markets.ts',
    'packages/domain/src/quotes.ts',
    'packages/hyperliquid-adapter/src/quotes/protocol.ts',
    'packages/hyperliquid-adapter/src/quotes/socket.ts',
    'packages/hyperliquid-adapter/src/quotes/state.ts',
    'packages/hyperliquid-adapter/src/quotes/session.ts',
    'packages/hyperliquid-adapter/src/quotes/scheduler.ts',
    'packages/hyperliquid-adapter/src/http.ts',
    'packages/hyperliquid-adapter/src/policy.ts',
    'packages/hyperliquid-adapter/src/public-reader.ts',
    'packages/hyperliquid-adapter/src/markets/registry.ts',
    'packages/hyperliquid-adapter/src/schemas/public.ts',
  ].map(async (path) => ({
    path,
    sha256: createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
  })),
);
let bytes = 0;
let lines = 0;
let outputError: string | null = null;
let ending = false;
const startedAt = Date.now();
function record(event: Record<string, unknown>) {
  if (ending || outputError) return;
  const line = JSON.stringify({ recordedAtMs: Date.now(), ...event }) + '\n';
  const length = Buffer.byteLength(line);
  if (bytes + length > 64 * 1024 * 1024 || stream.writableLength > 1024 * 1024) {
    outputError = 'Observation output cap reached';
    return;
  }
  bytes += length;
  lines++;
  hash.update(line);
  stream.write(line);
}
stream.on('error', (error) => {
  outputError = error.message;
});
function redactPublicTrades(raw: string): string {
  const parsed: unknown = JSON.parse(raw);
  function strip(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(strip);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => key !== 'users')
          .map(([key, child]) => [key, strip(child)]),
      );
    return value;
  }
  return JSON.stringify(strip(parsed));
}
const base = new PublicInfoReader();
const reader: PublicReader = {
  async request(request: PublicInfoRequest, signal?: AbortSignal) {
    const result = await base.request(request, signal);
    record({
      kind: 'http',
      endpoint: 'https://api.hyperliquid.xyz/info',
      request,
      startedAtMs: result.evidence.startedAtMs,
      receivedAtMs: result.receivedAtMs,
      status: result.evidence.status,
      raw: redactPublicTrades(result.evidence.rawText),
    });
    return result;
  },
};
const scheduler = new PublicRequestScheduler(reader, {
  onEvent: (event) => record({ kind: 'budget', ...event }),
});
let socketId = 0;
const liveMarkets = new Set<string>();
let liveAfterRecovery = false;
let forced = false;
const session = new QuoteSession({
  reader: scheduler,
  socketFactory: (handlers) => {
    const id = ++socketId;
    record({ kind: 'socket', socketId: id, endpoint: 'wss://api.hyperliquid.xyz/ws' });
    const socket = createQuoteSocketFactory({
      trace: (event) => {
        let raw: string;
        try {
          raw = redactPublicTrades(event.raw);
        } catch {
          raw = 'NON_JSON';
        }
        record({ kind: 'ws', socketId: id, ...event, raw });
      },
    })(handlers);
    return {
      send: (input) => socket.send(input),
      close: () => {
        record({ kind: 'socket_close', socketId: id });
        socket.close();
      },
    };
  },
  onEvent: (event) => {
    record({ kind: 'session', ...event });
    if (
      event.type === 'state' &&
      event.detail.state === 'LIVE' &&
      typeof event.detail.coin === 'string'
    ) {
      liveMarkets.add(event.detail.coin);
      if (forced) liveAfterRecovery = true;
    }
    if (['state', 'reconnect', 'selection'].includes(event.type))
      console.log(JSON.stringify(event));
  },
});
let stopped = false;
const interrupt = () => {
  stopped = true;
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
let switchedOne = false;
let switchedTwo = false;
let switchedBack = false;
let maxMinuteWeight = 0;
session.select('xyz:NVDA', '1m');
try {
  while (!stopped && !outputError && Date.now() - startedAt < seconds * 1000) {
    const elapsed = Date.now() - startedAt;
    if (values.exercise) {
      if (elapsed >= 20_000 && !switchedOne) {
        switchedOne = true;
        session.select('xyz:TSLA', '15m');
      }
      if (elapsed >= 40_000 && !switchedTwo) {
        switchedTwo = true;
        session.select('xyz:AMD', '1h');
      }
      if (elapsed >= 60_000 && !forced) {
        forced = true;
        session.interruptFor(30_000);
      }
      if (elapsed >= 120_000 && !switchedBack) {
        switchedBack = true;
        session.select('xyz:NVDA', '1m');
      }
    }
    const snapshot = session.getSnapshot();
    if (snapshot.connection === 'LIVE' && snapshot.selection) {
      liveMarkets.add(snapshot.selection.coin);
      if (forced) liveAfterRecovery = true;
    }
    const budget = scheduler.metrics;
    maxMinuteWeight = Math.max(maxMinuteWeight, budget.rollingMinuteWeight);
    const selected = snapshot.data?.markets.find(
      (market) => market.identity.key.coin === snapshot.selection?.coin,
    );
    const summary = {
      elapsedSeconds: Math.round(elapsed / 1000),
      connection: snapshot.connection,
      generation: snapshot.generation,
      coin: snapshot.selection?.coin,
      interval: snapshot.selection?.interval,
      revision: snapshot.revision,
      markets: snapshot.data?.markets.map((market) => ({
        identity: market.identity.key,
        assetId: market.identity.assetId,
        szDecimals: market.identity.szDecimals,
        maxLeverage: market.identity.maxLeverage,
        marginTableId: market.identity.marginTableId,
        marginMode: market.identity.marginMode,
        protocolStatus: market.identity.protocolStatus,
        collateral: market.identity.collateral,
        mark: market.context?.values.markPx ?? null,
        oracle: market.context?.values.oraclePx ?? null,
        health: market.health,
        ageMs: market.ageMs,
        clock: market.clock,
      })),
      last: snapshot.data?.trades.last?.px ?? null,
      lastAgeMs: snapshot.data?.trades.lastAgeMs ?? null,
      mark: selected?.context?.values.markPx ?? null,
      oracle: selected?.context?.values.oraclePx ?? null,
      book: snapshot.data ? { ...snapshot.data.book, data: snapshot.data.book.data } : null,
      candleCount: snapshot.data?.candles.data.length ?? 0,
      latestCandle: snapshot.data?.candles.data.at(-1) ?? null,
      candleError: snapshot.data?.candles.clock.error ?? null,
      historyGap: snapshot.historyGap,
      subscriptions: snapshot.activeSubscriptions,
      acknowledged: snapshot.acknowledgedSubscriptions,
      metrics: snapshot.metrics,
      counters: snapshot.data?.counters,
      budget,
      error: snapshot.error,
    };
    record({ kind: 'summary', ...summary });
    console.log(
      JSON.stringify({
        elapsedSeconds: summary.elapsedSeconds,
        connection: summary.connection,
        coin: summary.coin,
        last: summary.last,
        mark: summary.mark,
        oracle: summary.oracle,
        bookHealth: summary.book?.health,
        lastAgeMs: summary.lastAgeMs,
        subscriptions: summary.subscriptions,
        weight: budget.rollingMinuteWeight,
        error: summary.error,
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 5000));
  }
} finally {
  session.dispose();
  scheduler.dispose();
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  ending = true;
  await new Promise<void>((resolve) => {
    if (stream.destroyed) resolve();
    else stream.end(resolve);
  });
}
const passed =
  !outputError &&
  !stopped &&
  liveMarkets.size >= (values.exercise ? 3 : 1) &&
  (!values.exercise || liveAfterRecovery);
await writeFile(
  join(directory, 'manifest.json'),
  JSON.stringify(
    {
      schemaVersion: 1,
      sourceFiles,
      kind: 'live-public-mainnet-ws',
      workPackage: 'S1-03',
      runId,
      startedAtUtc: new Date(startedAt).toISOString(),
      completedAtUtc: new Date().toISOString(),
      requestedSeconds: seconds,
      exercise: values.exercise,
      liveMarkets: [...liveMarkets],
      forcedDisconnectMs: forced ? 30_000 : 0,
      liveAfterRecovery,
      network: 'mainnet',
      endpoints: ['https://api.hyperliquid.xyz/info', 'wss://api.hyperliquid.xyz/ws'],
      file: 'events.ndjson',
      bytes,
      lines,
      sha256: hash.digest('hex'),
      socketLifecycleRecorded: true,
      maxMinuteWeight,
      budget: scheduler.metrics,
      redaction:
        'Public trade users arrays removed; no wallet/account requests. JSON reserialized, not original wire bytes.',
      result: passed ? 'PASS' : 'INCOMPLETE',
      error: outputError,
      limits:
        'Short diagnostic observation only. Local forced disconnect is not a provider outage. No 60-minute stability, market-hours, account, order or complete trade-history acceptance.',
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
console.log('Saved observation: ' + directory);
if (!passed) process.exitCode = 1;
