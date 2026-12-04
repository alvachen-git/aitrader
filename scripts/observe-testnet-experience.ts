import { chromium, type Page, type CDPSession, type Request } from '@playwright/test';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { publicRequestSchema } from '../packages/execution-client/src/http';
import {
  ReadLedger,
  windowQuality,
  memoryQuality,
  sampleCoverage,
  unexpectedRead,
  percentile,
  type MarketWindow,
  type ReadFact,
} from './market-observation-model';

// Public market observer only: never connect wallets, read accounts, sign or send orders.
const { values } = parseArgs({
  options: {
    seconds: { type: 'string', default: '7200' },
    url: { type: 'string', default: 'http://127.0.0.1:3152' },
    network: { type: 'string', default: 'testnet' },
    scenario: { type: 'string', default: 'steady' },
  },
});
const seconds = Number(values.seconds),
  base = new URL(values.url!);
if (!['testnet', 'mainnet'].includes(values.network!)) throw new Error('network: testnet|mainnet');
if (!['steady', 'two-tabs', 'recovery', 'background'].includes(values.scenario!))
  throw new Error('scenario: steady|two-tabs|recovery|background');
if (!Number.isInteger(seconds) || seconds < 30 || seconds > 7200)
  throw new Error('seconds: 30..7200');
if (
  base.protocol !== 'http:' ||
  base.hostname !== '127.0.0.1' ||
  base.pathname !== '/' ||
  base.search ||
  base.hash ||
  base.username ||
  base.password
)
  throw new Error('Loopback HTTP URL required');
const network = values.network!,
  scenario = values.scenario!,
  startedAt = Date.now();
const infoUrl =
  network === 'mainnet'
    ? 'https://api.hyperliquid.xyz/info'
    : 'https://api.hyperliquid-testnet.xyz/info';
const wsUrl =
  network === 'mainnet' ? 'wss://api.hyperliquid.xyz/ws' : 'wss://api.hyperliquid-testnet.xyz/ws';
const directory = `output/playwright/market-stability/${network}-${scenario}-${new Date(startedAt).toISOString().replaceAll(':', '-')}`;
await mkdir(directory, { recursive: true });
const buildPath = `apps/${network}-web/.next/BUILD_ID`,
  buildId = (await readFile(buildPath, 'utf8')).trim();
const paths = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(
    (p) =>
      p.startsWith(`apps/${network}-web/`) ||
      /^(packages\/|pnpm-lock.yaml$|package.json$)/.test(p) ||
      ['scripts/observe-testnet-experience.ts', 'scripts/market-observation-model.ts'].includes(p),
  )
  .sort();
const hashFiles = () =>
  Promise.all(
    paths.map(async (path) => ({
      path,
      sha256: createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    })),
  );
const hashes = await hashFiles(),
  sourceHash = createHash('sha256').update(JSON.stringify(hashes)).digest('hex');
await writeFile(
  directory + '/source.json',
  JSON.stringify({ buildId, sourceHash, files: hashes }, null, 2),
);
const ledger = new ReadLedger(),
  reads = new WeakMap<Request, ReadFact>(),
  errors: string[] = [];
const channels: Record<string, number> = {},
  windows: MarketWindow[] = [],
  measures: number[] = [];
const recoveries: {
  kind: string;
  resumedAt: number;
  freshBookAt: number | null;
  recoveredAt: number | null;
  pass: boolean;
}[] = [];
const samples: Record<string, unknown>[] = [];
let stopped = false,
  finished = false,
  stopping = false,
  observedAt = 0,
  observedEnd = 0,
  contextLabel = 'startup';
const error = (code: string) => {
  if (!errors.includes(code)) errors.push(code);
};
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
process.on('SIGINT', () => {
  stopped = true;
});
process.on('SIGTERM', () => {
  stopped = true;
});
async function launchObserver() {
  if (scenario !== 'background') {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block',
    });
    return { browser, context, cleanup: async () => {} };
  }
  // Playwright's ordinary context forces pages visible. Use an owned empty profile with
  // noDefaults so the native hidden/visible lifecycle is tested, never a user profile.
  const profile = await mkdtemp(join(tmpdir(), 'stockperp-background-'));
  const child = spawn(
    chromium.executablePath(),
    [
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const cleanup = async () => {
    child.kill();
    await delay(500);
    await rm(profile, { recursive: true, force: true });
  };
  try {
    let port = '';
    for (let i = 0; i < 100; i++) {
      try {
        port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]!;
        break;
      } catch {
        await delay(100);
      }
    }
    if (!/^\d+$/.test(port)) throw new Error('OWNED_BROWSER_UNAVAILABLE');
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true });
    return { browser, context: browser.contexts()[0]!, cleanup };
  } catch (cause) {
    await cleanup();
    throw cause;
  }
}
const { browser, context, cleanup } = await launchObserver();
type Surface = {
  id: number;
  page: Page;
  cdp: CDPSession;
  coin: string;
  window: MarketWindow;
  sockets: Set<string>;
  maxSockets: number;
  starts: number[];
  maxReads: number;
  document: number;
  allStarts: number[];
  maxAllReads: number;
  lastBook: number;
  memory: Map<MarketWindow, number[]>;
  closed: boolean;
};
const surfaces: Surface[] = [];
let maxTotalSockets = 0;
let closedTabProof: { pageClosed: boolean; targetDestroyed: boolean; at: number } | null = null;
const observeTotalSockets = () => {
  maxTotalSockets = Math.max(
    maxTotalSockets,
    surfaces.reduce((n, s) => n + s.sockets.size, 0),
  );
};
function recordPhase(
  surface: Surface,
  phase: string,
  reason: string,
  visible: boolean,
  at: number,
) {
  if (surface.closed || surface.window.endedAt !== null) return;
  const previous = surface.window.phases.at(-1);
  if (
    previous &&
    previous.phase === phase &&
    previous.reason === reason &&
    previous.visible === visible
  )
    return;
  surface.window.phases.push({ at, phase, reason, visible });
}
async function newSurface() {
  const page = await context.newPage(),
    cdp = await context.newCDPSession(page);
  const window: MarketWindow = {
    page: surfaces.length + 1,
    coin: 'BTC',
    startedAt: Date.now(),
    endedAt: null,
    phases: [],
  };
  windows.push(window);
  const surface: Surface = {
    id: window.page,
    page,
    cdp,
    coin: 'BTC',
    window,
    sockets: new Set(),
    maxSockets: 0,
    starts: [],
    maxReads: 0,
    document: 0,
    allStarts: [],
    maxAllReads: 0,
    lastBook: 0,
    memory: new Map(),
    closed: false,
  };
  surfaces.push(surface);
  recordPhase(surface, 'connecting', 'startup', true, window.startedAt);
  await page.setViewportSize({ width: 1440, height: 900 });
  if (scenario === 'background') await page.bringToFront();
  await cdp.send('Page.enable');
  let loaderId = '';
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (frame.parentId || frame.loaderId === loaderId) return;
    loaderId = frame.loaderId;
    surface.document++;
    surface.starts = [];
  });
  // Route lifecycle includes execution-context destruction on reload; CDP's underlying
  // intercepted socket IDs can survive without a matching webSocketClosed event.
  let socketId = 0;
  await page.routeWebSocket('**/*', (route) => {
    if (route.url() !== wsUrl) {
      error('BLOCKED_WS_ORIGIN');
      void route.close();
      return;
    }
    const id = String(++socketId),
      server = route.connectToServer();
    surface.sockets.add(id);
    surface.maxSockets = Math.max(surface.maxSockets, surface.sockets.size);
    observeTotalSockets();
    route.onClose((code, reason) => {
      surface.sockets.delete(id);
      void server.close({
        ...(code === undefined ? {} : { code }),
        ...(reason === undefined ? {} : { reason }),
      });
    });
    server.onClose((code, reason) => {
      surface.sockets.delete(id);
      void route.close({
        ...(code === undefined ? {} : { code }),
        ...(reason === undefined ? {} : { reason }),
      });
    });
    route.onMessage((raw) => {
      try {
        const msg = JSON.parse(String(raw));
        const allowed =
          msg.method === 'ping' ||
          (['subscribe', 'unsubscribe'].includes(msg.method) &&
            ['activeAssetCtx', 'l2Book', 'trades', 'candle'].includes(msg.subscription?.type) &&
            ['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'].includes(msg.subscription?.coin));
        if (!allowed) throw new Error();
        server.send(raw);
      } catch {
        error('BLOCKED_NON_PUBLIC_WS');
        void route.close();
        void server.close();
      }
    });
    server.onMessage((raw) => {
      try {
        const msg = JSON.parse(String(raw));
        channels[String(msg.channel)] = (channels[String(msg.channel)] ?? 0) + 1;
        if (
          msg.channel === 'l2Book' &&
          msg.data?.coin === surface.coin &&
          Number.isFinite(msg.data?.time)
        )
          surface.lastBook = Math.max(surface.lastBook, msg.data.time);
      } catch {
        error('INVALID_JSON_WS');
      }
      route.send(raw);
    });
  });
  await page.exposeFunction(
    '__stockperpObservePhase',
    (fact: { at: number; phase: string; reason: string; visible: boolean; market: string }) => {
      if (!fact.market.includes(surface.coin.replace('xyz:', ''))) return;
      recordPhase(surface, fact.phase, fact.reason, fact.visible, fact.at);
    },
  );
  // Raw browser source avoids tsx/esbuild name helpers leaking into the page realm.
  await page.addInitScript({
    content: `(() => {
    let previous = '';
    const check = () => {
      const node = document.querySelector('[data-testid=market-live]');
      if (!node) return;
      const fact = { at: Date.now(), phase: node.getAttribute('data-phase') || '', reason: node.getAttribute('data-reason') || '', visible: !document.hidden, market: document.querySelector('[data-testid=market-selector]')?.textContent || '' };
      const key = JSON.stringify({ ...fact, at: 0 });
      if (key === previous) return;
      previous = key;
      void window.__stockperpObservePhase(fact).catch(() => {});
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase', 'data-reason'] });
    document.addEventListener('visibilitychange', check);
  })();`,
  });
  page.on('pageerror', (cause) => error('UNHANDLED_PAGE_ERROR: ' + cause.message.slice(0, 240)));
  page.on('response', (r) => {
    const fact = reads.get(r.request());
    if (fact) ledger.response(fact, r.status(), Date.now());
  });
  page.on('requestfinished', async (request) => {
    const fact = reads.get(request);
    if (!fact || stopping) return;
    ledger.finish(fact, Date.now(), contextLabel);
    if (
      fact.document === surface.document &&
      fact.type === 'l2Book' &&
      fact.outcome === 'completed'
    ) {
      try {
        const body = await (await request.response())?.json();
        if (body?.coin === surface.coin && Number.isFinite(body.time))
          surface.lastBook = Math.max(surface.lastBook, body.time);
      } catch {
        error('BOOK_BODY_UNREADABLE');
      }
    }
  });
  page.on('requestfailed', (request) => {
    const fact = reads.get(request);
    if (fact && !stopping)
      ledger.fail(fact, request.failure()?.errorText ?? 'UNKNOWN', Date.now(), contextLabel);
  });
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (new URL(req.url()).origin === base.origin && ['GET', 'HEAD'].includes(req.method()))
      return route.continue();
    try {
      if (req.url() !== infoUrl || req.method() !== 'POST') throw new Error();
      const parsed = publicRequestSchema.parse(req.postDataJSON());
      reads.set(
        req,
        ledger.start(surface.id, parsed.type, Date.now(), contextLabel, surface.document),
      );
      surface.starts = surface.starts.filter((t) => Date.now() - t < 60000);
      surface.starts.push(Date.now());
      surface.maxReads = Math.max(surface.maxReads, surface.starts.length);
      surface.allStarts = surface.allStarts.filter((t) => Date.now() - t < 60000);
      surface.allStarts.push(Date.now());
      surface.maxAllReads = Math.max(surface.maxAllReads, surface.allStarts.length);
      return route.continue();
    } catch {
      error('BLOCKED_NON_PUBLIC_HTTP');
      return route.abort();
    }
  });
  return surface;
}
async function open(surface: Surface) {
  await surface.page.goto(base.origin + '/trade');
  await surface.page
    .getByTestId('market-live')
    .filter({ hasText: 'LIVE' })
    .waitFor({ timeout: 90000 });
  const book = surface.page.getByRole('button', { name: '開啟盤口', exact: true });
  if (await book.count()) await book.click();
}
async function select(surface: Surface, coin: string) {
  contextLabel = 'market-switch';
  const at = Date.now();
  surface.window.endedAt = at;
  const window: MarketWindow = { page: surface.id, coin, startedAt: at, endedAt: null, phases: [] };
  windows.push(window);
  surface.window = window;
  surface.coin = coin;
  surface.lastBook = 0;
  recordPhase(surface, 'connecting', 'market-switch', true, at);
  await surface.page.getByTestId('market-selector').click();
  await surface.page.getByRole('dialog').locator(`[data-market="${coin}"]`).click();
  contextLabel = 'steady';
}
async function checkpoint(surface: Surface) {
  await surface.cdp.send('HeapProfiler.collectGarbage');
  const heap = await surface.cdp.send('Runtime.getHeapUsage');
  const values = surface.memory.get(surface.window) ?? [];
  values.push(heap.usedSize);
  surface.memory.set(surface.window, values);
}
async function sample(surface: Surface) {
  if (surface.closed) return;
  const [heap, dom, ui] = await Promise.all([
    surface.cdp.send('Runtime.getHeapUsage'),
    surface.cdp.send('Memory.getDOMCounters'),
    surface.page.evaluate(() => {
      const node = document.querySelector('[data-testid=market-live]');
      const timing = performance.getEntriesByName('stockperp.market.render').map((m) => m.duration);
      performance.clearMeasures('stockperp.market.render');
      return {
        phase: node?.getAttribute('data-phase') ?? '',
        reason: node?.getAttribute('data-reason') ?? '',
        visible: !document.hidden,
        timing,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    }),
  ]);
  measures.push(...ui.timing);
  recordPhase(surface, ui.phase, ui.reason, ui.visible, Date.now());
  const fact = {
    at: Date.now(),
    elapsedSeconds: (Date.now() - observedAt) / 1000,
    page: surface.id,
    coin: surface.coin,
    phase: ui.phase,
    reason: ui.reason,
    visible: ui.visible,
    heapBytes: heap.usedSize,
    domNodes: dom.nodes,
    sockets: surface.sockets.size,
    overflow: ui.overflow,
  };
  samples.push(fact);
  await appendFile(directory + '/samples.ndjson', JSON.stringify(fact) + '\n');
  if (ui.overflow) error('HORIZONTAL_OVERFLOW');
  if (ledger.summary(Date.now()).overdue) error('REQUEST_OVERDUE');
}
function summary() {
  const now = observedEnd || Date.now();
  const marketQuality = windows.map((w) => windowQuality(w, now));
  const memory = surfaces.flatMap((s) =>
    [...s.memory].map(([w, v]) => ({ page: s.id, coin: w.coin, ...memoryQuality(v) })),
  );
  const readSummary = ledger.summary(now),
    p95 = percentile(measures, 0.95);
  const unexpectedReads = ledger.rows.filter(unexpectedRead);
  const coverage = surfaces.map((s) => ({
    page: s.id,
    ...sampleCoverage(
      samples.filter((x) => x.page === s.id).map((x) => Number(x.at)),
      Math.max(observedAt, windows.find((w) => w.page === s.id)!.startedAt),
      s.closed ? (s.window.endedAt ?? now) : now,
    ),
  }));
  const qualityFailures = [...errors];
  if (!['recovery', 'background'].includes(scenario) && coverage.some((c) => !c.pass))
    qualityFailures.push('SAMPLING_GAP');
  if (unexpectedReads.length) qualityFailures.push('UNEXPECTED_READ_FAILURE');
  if (!['recovery', 'background'].includes(scenario) && marketQuality.some((q) => !q.pass))
    qualityFailures.push('MARKET_STABILITY_THRESHOLD');
  if (
    !['recovery', 'background'].includes(scenario) &&
    (memory.length === 0 || memory.some((m) => !m.pass))
  )
    qualityFailures.push('MEMORY_THRESHOLD_OR_MISSING_CHECKPOINT');
  // Hidden/frozen RAF and initial foreground work are part of recovery latency, not
  // steady visible rendering. Preserve their raw timings, but apply the 150 ms gate
  // to the long visible-market runs; recovery has its own fresh-data deadline.
  if (!['recovery', 'background'].includes(scenario) && (p95 === null || p95 > 150))
    qualityFailures.push('RENDER_THRESHOLD_OR_NO_SAMPLES');
  if (surfaces.some((s) => s.maxReads > 30)) qualityFailures.push('DISPLAY_BUDGET_EXCEEDED');
  if (surfaces.some((s) => s.maxSockets > 2)) qualityFailures.push('SOCKET_GROWTH');
  if (
    (scenario === 'recovery' && recoveries.length < 7) ||
    (scenario === 'background' && recoveries.length < 1) ||
    recoveries.some((r) => !r.pass)
  )
    qualityFailures.push('RECOVERY_THRESHOLD');
  const runStatus = finished && !stopped ? 'COMPLETE' : 'INCOMPLETE';
  return {
    schemaVersion: 4,
    buildId,
    sourceHash,
    network,
    scenario,
    startedAt: new Date(startedAt).toISOString(),
    requestedSeconds: seconds,
    observedSeconds: observedAt ? (now - observedAt) / 1000 : 0,
    runStatus,
    qualityStatus:
      runStatus !== 'COMPLETE' ? 'INCOMPLETE' : qualityFailures.length ? 'FAIL' : 'PASS',
    qualityFailures,
    scope:
      'Public mainnet/testnet market only; no wallet, account, order, physical phone or operating-system sleep acceptance',
    marketQuality,
    coverage,
    memory,
    requests: readSummary,
    unexpectedReads: unexpectedReads.map((r) => r.id),
    maxTotalSockets,
    closedTabProof,
    pages: surfaces.map((s) => ({
      id: s.id,
      maxSockets: s.maxSockets,
      maxReadsPerDocumentMinute: s.maxReads,
      maxReadsPerMinuteAcrossReload: s.maxAllReads,
      documents: s.document,
      closed: s.closed,
    })),
    channels,
    render: {
      acceptanceScope: ['recovery', 'background'].includes(scenario)
        ? 'diagnostic-only; recovery latency is gated separately'
        : 'visible steady run; P95 <= 150 ms',
      count: measures.length,
      p50Ms: percentile(measures, 0.5),
      p95Ms: p95,
      maxMs: measures.length ? Math.max(...measures) : null,
    },
    recoveries,
    totalSamples: samples.length,
  };
}
async function save() {
  await writeFile(directory + '/report.json', JSON.stringify(summary(), null, 2));
  await writeFile(directory + '/requests.json', JSON.stringify(ledger.rows, null, 2));
  await writeFile(directory + '/transitions.json', JSON.stringify(windows, null, 2));
}
async function waitFresh(surface: Surface, kind: string, resumedAt: number) {
  let recoveredAt: number | null = null;
  while (!stopped && Date.now() - resumedAt < 15000) {
    await sample(surface);
    if (surface.lastBook >= resumedAt && surface.window.phases.at(-1)?.phase === 'live') {
      recoveredAt = Date.now();
      break;
    }
    await delay(250);
  }
  recoveries.push({
    kind,
    resumedAt,
    freshBookAt: surface.lastBook >= resumedAt ? surface.lastBook : null,
    recoveredAt,
    pass: recoveredAt !== null && recoveredAt - resumedAt <= 15000,
  });
}
try {
  const a = await newSurface();
  await open(a);
  await a.page.screenshot({ path: directory + '/start.png' });
  observedAt = Date.now();
  contextLabel = 'steady';
  if (scenario === 'background') {
    const other = await context.newPage();
    await other.goto('about:blank');
    await other.bringToFront();
    await delay(1000);
    await sample(a);
    if (
      (await a.page.evaluate(() => !document.hidden)) ||
      a.window.phases.at(-1)?.phase !== 'paused'
    )
      error('BACKGROUND_NOT_OBSERVED');
    const beforeReads = ledger.rows.length;
    for (let i = 0; i < 30 && !stopped; i++) {
      await sample(a);
      await delay(1000);
    }
    if (ledger.rows.length !== beforeReads) error('BACKGROUND_PUBLIC_READS_CONTINUED');
    const resumed = Date.now();
    await a.page.bringToFront();
    await waitFresh(a, 'visible-after-hidden-30s', resumed);
    if (await a.page.evaluate(() => document.hidden)) error('FOREGROUND_NOT_OBSERVED');
    await other.close();
    finished = !stopped;
  } else if (scenario === 'recovery') {
    for (let i = 0; i < 5; i++) {
      await sample(a);
      await delay(1000);
    }
    contextLabel = 'fault:offline';
    await context.setOffline(true);
    for (let i = 0; i < 30; i++) {
      await sample(a);
      await delay(1000);
    }
    if (a.window.phases.at(-1)?.phase === 'live') error('OFFLINE_STILL_LIVE');
    const online = Date.now();
    await context.setOffline(false);
    await waitFresh(a, 'offline-30s', online);
    contextLabel = 'steady';
    await delay(5000);
    contextLabel = 'fault:freeze';
    await a.cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    // Separate from normal availability, and bounded so cancellation remains responsive.
    for (let i = 0; i < 12 && !stopped; i++) await delay(5000);
    const thaw = Date.now();
    await a.cdp.send('Page.setWebLifecycleState', { state: 'active' });
    await waitFresh(a, 'page-freeze-60s', thaw);
    contextLabel = 'fault:reload';
    const reload = Date.now();
    a.lastBook = 0;
    await a.page.reload();
    await waitFresh(a, 'reload', reload);
    contextLabel = 'market-switch';
    for (const coin of ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD', 'BTC']) {
      await select(a, coin);
      const at = a.window.startedAt;
      await waitFresh(a, 'switch:' + coin, at);
      await delay(2000);
    }
    finished = !stopped;
  } else {
    const b = scenario === 'two-tabs' ? await newSurface() : null;
    if (b) await open(b);
    let stage = 0,
      minute = -1;
    await checkpoint(a);
    if (b) await checkpoint(b);
    while (!stopped && Date.now() - observedAt < seconds * 1000) {
      const elapsed = Date.now() - observedAt;
      const next =
        scenario === 'steady'
          ? Math.min(3, Math.floor(elapsed / Math.max(60000, seconds * 250)))
          : elapsed >= seconds * 500
            ? 1
            : 0;
      if (next !== stage) {
        if (b) {
          await checkpoint(b);
          await select(b, 'xyz:NVDA');
          await b.page.bringToFront();
        } else {
          await checkpoint(a);
          await select(a, ['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'][next]!);
        }
        stage = next;
      }
      for (const surface of surfaces) {
        await sample(surface);
        const age = Date.now() - surface.window.startedAt;
        // Compare GC checkpoints only within the same market; warmup allocations settle first.
        if (age >= 60000 && (surface.memory.get(surface.window)?.length ?? 0) === 0)
          await checkpoint(surface);
      }
      if (Math.floor(elapsed / 60000) !== minute) {
        minute = Math.floor(elapsed / 60000);
        await save();
        process.stdout.write(
          JSON.stringify({
            directory,
            minute,
            latest: samples.slice(-surfaces.length),
            requests: ledger.summary(Date.now()),
          }) + '\n',
        );
      }
      await delay(1000);
    }
    for (const surface of surfaces) await checkpoint(surface);
    if (b) {
      b.window.endedAt = Date.now();
      b.closed = true;
      const { targetInfo } = await b.cdp.send('Target.getTargetInfo');
      await b.page.close();
      const root = await browser.newBrowserCDPSession();
      const { targetInfos } = await root.send('Target.getTargets');
      closedTabProof = {
        pageClosed: b.page.isClosed(),
        targetDestroyed: !targetInfos.some((t) => t.targetId === targetInfo.targetId),
        at: Date.now(),
      };
      await root.detach();
      // A destroyed page target releases its socket ownership even if Playwright
      // disposes the route before delivering its close callback. Do not claim a TCP FIN.
      if (closedTabProof.pageClosed && closedTabProof.targetDestroyed) b.sockets.clear();
      else error('CLOSED_TAB_TARGET_RETAINED');
      await a.page.bringToFront();
      const resumed = Date.now();
      await waitFresh(a, 'after-second-tab-close', resumed);
      if (a.sockets.size > 1) error('SOCKETS_NOT_RELEASED');
    }
    finished = !stopped;
  }
  observedEnd = Date.now();
  for (const surface of surfaces)
    if (surface.window.endedAt === null) surface.window.endedAt = observedEnd;
  await surfaces[0]!.page.screenshot({ path: directory + '/finish.png' });
  const endHash = createHash('sha256')
    .update(JSON.stringify(await hashFiles()))
    .digest('hex');
  if (endHash !== sourceHash || (await readFile(buildPath, 'utf8')).trim() !== buildId)
    error('BUILD_OR_SOURCE_CHANGED');
} catch (cause) {
  error(
    'OBSERVER_EXCEPTION: ' + (cause instanceof Error ? cause.message.slice(0, 240) : 'unknown'),
  );
} finally {
  observedEnd ||= Date.now();
  for (const surface of surfaces) surface.window.endedAt ??= observedEnd;
  // Explicit shutdown cutoff: do not invent failures for requests interrupted by closing our own browser.
  if (ledger.summary(observedEnd).overdue) error('REQUEST_OVERDUE_AT_STOP');
  ledger.stop(observedEnd);
  stopping = true;
  await save();
  try {
    await browser.close();
  } finally {
    await cleanup();
  }
  process.stdout.write(JSON.stringify({ directory, ...summary() }) + '\n');
}
if (summary().qualityStatus !== 'PASS') process.exitCode = 1;
