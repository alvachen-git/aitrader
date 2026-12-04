import { chromium } from '@playwright/test';
import { parseArgs } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  parsePublicInfoRequest,
  decodePublicResponse,
} from '../packages/hyperliquid-adapter/src/schemas/public';
import {
  quoteSubscriptionSchema,
  decodeQuoteMessage,
} from '../packages/hyperliquid-adapter/src/quotes/protocol';
import { assessTerminalSamples, resourceLimits, type TerminalSample } from './terminal-evidence';

if (process.env.CI) throw new Error('Live observations must be explicitly run locally.');
const { values } = parseArgs({
  options: {
    seconds: { type: 'string', default: '3600' },
    url: { type: 'string', default: 'http://127.0.0.1:3102' },
    window: { type: 'string', default: 'unclassified' },
    basis: { type: 'string', default: 'Not classified; requires official calendar review.' },
  },
});
const seconds = Number(values.seconds),
  base = new URL(values.url!);
if (!Number.isInteger(seconds) || seconds < 15 || seconds > 7200)
  throw new Error('--seconds must be 15..7200');
if (
  base.protocol !== 'http:' ||
  base.hostname !== '127.0.0.1' ||
  base.username ||
  base.password ||
  base.pathname !== '/' ||
  base.search ||
  base.hash
)
  throw new Error('Use a loopback-only HTTP base URL.');
if (!['unclassified', 'off-hours', 'regular', 'weekend'].includes(values.window!))
  throw new Error('Unknown window label');
const startedAt = Date.now(),
  runId = new Date(startedAt).toISOString().replaceAll(':', '-') + '-' + randomUUID().slice(0, 8),
  directory = join('docs/qa/s1-07/observations', runId);
await mkdir(directory, { recursive: true });
const file = join(directory, 'events.ndjson');
await writeFile(file, '', { flag: 'wx' });
const hash = createHash('sha256');
let bytes = 0,
  stopped = false;
const errors: string[] = [],
  samples: TerminalSample[] = [];
function record(event: Record<string, unknown>) {
  const line = JSON.stringify({ atMs: Date.now(), ...event }) + '\n';
  if (bytes + Buffer.byteLength(line) > 128 * 1024 * 1024) {
    if (!errors.includes('OUTPUT_CAP')) errors.push('OUTPUT_CAP');
    stopped = true;
    return;
  }
  appendFileSync(file, line);
  hash.update(line);
  bytes += Buffer.byteLength(line);
}
function error(reason: string) {
  errors.push(reason);
  record({ kind: 'error', reason });
}
const sourcePaths = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(
    (p) =>
      p &&
      /^(apps|packages)\/|^scripts\/(observe-terminal|terminal-evidence)\.ts$|^(pnpm-lock.yaml|package.json)$/.test(
        p,
      ),
  );
const sourceFiles = await Promise.all(
  sourcePaths.sort().map(async (path) => ({
    path,
    sha256: createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
  })),
);
const buildId = (await readFile('apps/web/.next/BUILD_ID', 'utf8')).trim();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  }),
  page = await context.newPage(),
  cdp = await context.newCDPSession(page);
const sockets = new Map<string, Set<string>>(),
  pending = new Set<Promise<void>>();
let wsFrames = 0,
  httpCount = 0;
const sampled = new Map<string, number>();
const strip = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(strip)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => key !== 'users')
            .map(([key, v]) => [key, strip(v)]),
        )
      : value;
await cdp.send('Network.enable');
cdp.on('Network.webSocketCreated', (e) => {
  sockets.set(e.requestId, new Set());
  record({ kind: 'socket_open', id: e.requestId, url: e.url });
  if (e.url !== 'wss://api.hyperliquid.xyz/ws') error('NON_PUBLIC_SOCKET');
});
cdp.on('Network.webSocketClosed', (e) => {
  sockets.delete(e.requestId);
  record({ kind: 'socket_close', id: e.requestId });
});
cdp.on('Network.webSocketFrameSent', (e) => {
  try {
    const message = JSON.parse(e.response.payloadData);
    if (!['subscribe', 'unsubscribe', 'ping'].includes(message.method))
      throw new Error('WRITE_FRAME');
    if (message.method !== 'ping') {
      const key = JSON.stringify(quoteSubscriptionSchema.parse(message.subscription)),
        subs = sockets.get(e.requestId);
      if (!subs) throw new Error('UNKNOWN_SOCKET');
      if (message.method === 'subscribe') {
        if (subs.has(key)) throw new Error('DUPLICATE_SUBSCRIPTION');
        subs.add(key);
      } else subs.delete(key);
    }
    record({ kind: 'ws_out', id: e.requestId, message });
  } catch {
    error('INVALID_OUTBOUND_WS');
  }
});
cdp.on('Network.webSocketFrameReceived', (e) => {
  try {
    const message = decodeQuoteMessage(e.response.payloadData);
    wsFrames++;
    const key = message.channel + ('coin' in message ? ':' + message.coin : '');
    if (Date.now() - (sampled.get(key) ?? 0) >= 60_000) {
      sampled.set(key, Date.now());
      record({
        kind: 'ws_sample',
        id: e.requestId,
        message: strip(JSON.parse(e.response.payloadData)),
      });
    }
  } catch {
    error('INVALID_INBOUND_WS');
  }
});
page.on('pageerror', () => error('PAGE_ERROR'));
page.on('console', (message) => {
  if (message.type() === 'error') error('CONSOLE_ERROR');
});
await page.route('**/*', async (route) => {
  const request = route.request(),
    url = new URL(request.url());
  if (url.origin === base.origin && ['GET', 'HEAD'].includes(request.method()))
    return route.continue();
  try {
    if (request.url() !== 'https://api.hyperliquid.xyz/info' || request.method() !== 'POST')
      throw new Error('UNEXPECTED_HTTP');
    const q = parsePublicInfoRequest(request.postDataJSON());
    record({ kind: 'http_request', request: q });
    return route.continue();
  } catch {
    error('NON_PUBLIC_HTTP');
    return route.abort();
  }
});
page.on('response', (response) => {
  if (response.url() !== 'https://api.hyperliquid.xyz/info') return;
  const job = (async () => {
    const q = parsePublicInfoRequest(response.request().postDataJSON());
    try {
      const data = await response.json();
      if (response.status() === 200) decodePublicResponse(q, data);
      httpCount++;
      record({
        kind: 'http',
        endpoint: response.url(),
        request: q,
        status: response.status(),
        data: strip(data),
      });
    } catch {
      record({ kind: 'http_failure', request: q, status: response.status() });
    }
  })();
  pending.add(job);
  void job.finally(() => pending.delete(job));
});
const interrupt = () => {
  stopped = true;
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
record({ kind: 'start', window: values.window, basis: values.basis, buildId });
let observationStarted = 0,
  lastGc = -1,
  lastProgress = -1;
try {
  await page.goto(base.origin + '/trade/xyz/NVDA');
  await page
    .getByTestId('terminal-connection')
    .filter({ hasText: 'Live' })
    .waitFor({ timeout: 90000 });
  await page.getByTestId('observation-size').fill('1');
  await page.getByTestId('observation-notional').fill('10000');
  observationStarted = performance.now();
  while (!stopped) {
    const elapsed = performance.now() - observationStarted;
    const collected = Math.floor(elapsed / 300000) > lastGc;
    if (collected) {
      await cdp.send('HeapProfiler.collectGarbage');
      lastGc = Math.floor(elapsed / 300000);
    }
    const [heap, dom, ui] = await Promise.all([
      cdp.send('Runtime.getHeapUsage'),
      cdp.send('Memory.getDOMCounters'),
      page.evaluate(() => {
        const element = document.querySelector<HTMLElement>('[data-testid=terminal-diagnostics]')!;
        const data = element.dataset;
        return {
          state: document.querySelector('[data-testid=terminal-connection]')!.textContent!.trim(),
          coin:
            document.querySelector('[data-testid=terminal-orderbook]')?.getAttribute('data-coin') ??
            '',
          weight: Number(data.weight ?? 0),
          requests: Number(data.requests ?? 0),
          retries: Number(data.retries ?? 0),
          generation: Number(data.generation ?? 0),
          reconnects: Number(data.reconnects ?? 0),
          invalidFrames: Number(data.invalidFrames ?? 0),
          timers: Number(data.timers ?? 0),
          quoteSubscriptions: Number(data.quoteSubscriptions ?? 0),
          accountSubscriptions: Number(data.accountSubscriptions ?? 0),
          bookAgeMs: data.bookAge ? Number(data.bookAge) : null,
          bookHealth: element.dataset.bookHealth ?? 'unavailable',
          contextAgeMs: data.contextAge ? Number(data.contextAge) : null,
          depthVisible: !!document.querySelector('[data-testid=depth-result]'),
        };
      }),
    ]);
    const sample: TerminalSample = {
      kind: 'sample',
      atMs: Date.now(),
      elapsedMs: elapsed,
      ...ui,
      heapBytes: heap.usedSize,
      nodes: dom.nodes,
      listeners: dom.jsEventListeners,
      collected,
      sockets: sockets.size,
      subscriptionCount: [...sockets.values()].reduce((sum, s) => sum + s.size, 0),
    };
    samples.push(sample);
    record(sample);
    const minute = Math.floor(elapsed / 60000);
    if (minute !== lastProgress) {
      lastProgress = minute;
      console.log(
        JSON.stringify({
          directory,
          elapsedSeconds: Math.floor(elapsed / 1000),
          state: ui.state,
          bookHealth: ui.bookHealth,
          sockets: sockets.size,
          weight: ui.weight,
          heapMiB: Math.round((heap.usedSize / 1048576) * 10) / 10,
          errors: errors.length,
        }),
      );
    }
    if (elapsed >= seconds * 1000) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  await page.screenshot({ path: join(directory, 'final-page.png'), fullPage: true });
  // A full document navigation can detach CDP before its socket-close events.
  // Exercise the app's existing visibility handler before detaching the page.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  for (let i = 0; i < 50 && sockets.size; i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  record({
    kind: 'cleanup',
    stimulus: 'injected visibilitychange after observation',
    sockets: sockets.size,
    subscriptions: [...sockets.values()].reduce((n, s) => n + s.size, 0),
  });
  if (sockets.size) error('SOCKET_CLEANUP_FAILED');
  await page.goto(base.origin + '/account');
} catch (cause) {
  console.error(cause instanceof Error ? cause.message : 'Unknown observation failure');
  error('OBSERVATION_ABORTED');
} finally {
  await Promise.allSettled([...pending]);
  await context.close();
  await browser.close();
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
}
const assessment = assessTerminalSamples(samples, seconds);
const result =
  stopped || !observationStarted
    ? 'INCOMPLETE'
    : errors.length || assessment.issues.length
      ? 'FAIL'
      : 'PASS';
await writeFile(
  join(directory, 'manifest.json'),
  JSON.stringify(
    {
      schemaVersion: 1,
      kind: 'live-public-terminal-browser',
      network: 'mainnet',
      url: base.origin,
      buildId,
      sourceFiles,
      requestedSeconds: seconds,
      startedAtUtc: new Date(startedAt).toISOString(),
      completedAtUtc: new Date().toISOString(),
      window: { label: values.window, basis: values.basis, verified: false },
      resourceLimits,
      file: 'events.ndjson',
      bytes,
      sha256: hash.digest('hex'),
      result,
      assessment,
      errors,
      wsFrames,
      httpCount,
      redaction:
        'No wallet or account queries. Public trade users removed. HTTP bodies retained; WS input sampled at most once per channel/coin/minute. Events are reserialized, not original wire bytes.',
      limits:
        'One real Chromium public page, wall-clock sampling. GC each five minutes for comparable retained heap. Resource thresholds are regression gates, not proof of absence of all leaks. Wallet/real-account and other market windows require separate evidence.',
    },
    null,
    2,
  ) + '\n',
);
console.log(JSON.stringify({ directory, result, assessment }));
if (result !== 'PASS') process.exitCode = 1;
