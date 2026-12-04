import { expect, test, type WebSocketRoute } from '@playwright/test';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parsePublicInfoRequest } from '../../packages/hyperliquid-adapter/src/schemas/public';
import { serializeReadOnlyWsMessage } from '../../packages/hyperliquid-adapter/src/policy';
import {
  quoteSubscriptionSchema,
  decodeQuoteMessage,
} from '../../packages/hyperliquid-adapter/src/quotes/protocol';

test('real public terminal recovers after a 30 second locally injected transport outage', async ({
  page,
}) => {
  if (process.env.CI) throw new Error('Live public checks are explicit local commands only.');
  const startedAt = Date.now(),
    dir = 'docs/qa/s1-07/public-recovery/' + new Date(startedAt).toISOString().replaceAll(':', '-');
  await mkdir(dir, { recursive: true });
  const events: Record<string, unknown>[] = [],
    open = new Map<WebSocketRoute, WebSocketRoute>(),
    subs = new Map<WebSocketRoute, Set<string>>();
  const record = (row: Record<string, unknown>) => events.push({ atMs: Date.now(), ...row });
  let offline = false,
    complete = false,
    frames = 0,
    maxSockets = 0;
  await page.route('https://api.hyperliquid.xyz/**', async (route) => {
    expect(route.request().url()).toBe('https://api.hyperliquid.xyz/info');
    const q = parsePublicInfoRequest(route.request().postDataJSON());
    record({ kind: 'http_request', request: q, offline });
    if (offline) await route.abort('internetdisconnected');
    else await route.continue();
  });
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', (socket) => {
    if (offline) {
      socket.close();
      return;
    }
    const server = socket.connectToServer();
    open.set(socket, server);
    subs.set(socket, new Set());
    maxSockets = Math.max(maxSockets, open.size);
    record({ kind: 'socket', endpoint: 'wss://api.hyperliquid.xyz/ws' });
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      serializeReadOnlyWsMessage(message);
      if (message.method !== 'ping') {
        const key = JSON.stringify(quoteSubscriptionSchema.parse(message.subscription));
        if (message.method === 'subscribe') {
          expect(subs.get(socket)?.has(key)).toBe(false);
          subs.get(socket)?.add(key);
        } else subs.get(socket)?.delete(key);
      }
      record({ kind: 'ws_out', message });
      server.send(raw);
    });
    server.onMessage((raw) => {
      decodeQuoteMessage(String(raw));
      frames++;
      socket.send(raw);
    });
    socket.onClose(() => {
      open.delete(socket);
      subs.delete(socket);
      server.close();
    });
    server.onClose(() => {
      open.delete(socket);
      subs.delete(socket);
      socket.close();
    });
  });
  try {
    await page.goto('/trade/xyz/NVDA');
    await expect(page.getByTestId('terminal-connection')).toContainText('Live', { timeout: 90000 });
    await page.getByTestId('observation-size').fill('1');
    await page.getByTestId('observation-notional').fill('10000');
    await expect(page.getByTestId('depth-result')).toBeVisible({ timeout: 15000 });
    record({ kind: 'initial_live', frames });
    offline = true;
    for (const [socket, server] of open) {
      server.close();
      socket.close();
    }
    open.clear();
    subs.clear();
    const offlineAt = Date.now();
    record({ kind: 'offline_start', atMs: offlineAt });
    await expect(page.getByTestId('terminal-connection')).not.toContainText('Live');
    await expect(page.getByTestId('depth-result')).toHaveCount(0);
    await expect(page.getByTestId('funding-result')).toHaveCount(0);
    await page.screenshot({ path: dir + '/offline.png', fullPage: true });
    await page.waitForTimeout(Math.max(0, 30000 - (Date.now() - offlineAt)));
    const resumedAt = Date.now();
    record({ kind: 'offline_end', atMs: resumedAt, durationMs: resumedAt - offlineAt });
    offline = false;
    await expect(page.getByTestId('terminal-connection')).toContainText('Live', { timeout: 90000 });
    await expect(page.getByTestId('depth-result')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('funding-result')).toBeVisible({ timeout: 15000 });
    expect(maxSockets).toBeLessThanOrEqual(1);
    expect(open.size).toBe(1);
    expect([...subs.values()].reduce((n, s) => n + s.size, 0)).toBe(6);
    record({
      kind: 'recovered',
      frames,
      subscriptions: 6,
      weight: Number(await page.getByTestId('terminal-diagnostics').getAttribute('data-weight')),
    });
    await page.screenshot({ path: dir + '/recovered.png', fullPage: true });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => open.size).toBe(0);
    record({ kind: 'cleanup', sockets: 0 });
    complete = true;
  } finally {
    const raw = events.map((event) => JSON.stringify(event)).join('\n') + '\n';
    await writeFile(dir + '/events.ndjson', raw);
    await writeFile(
      dir + '/manifest.json',
      JSON.stringify(
        {
          kind: 'live-public-local-outage',
          network: 'mainnet',
          result: complete ? 'PASS' : 'FAIL',
          startedAtUtc: new Date(startedAt).toISOString(),
          completedAtUtc: new Date().toISOString(),
          buildId: (await readFile('apps/web/.next/BUILD_ID', 'utf8')).trim(),
          file: 'events.ndjson',
          sha256: createHash('sha256').update(raw).digest('hex'),
          bytes: Buffer.byteLength(raw),
          frames,
          maxSockets,
          limits:
            'Actual mainnet public responses through a local test proxy. A 30s transport failure is injected locally; this is not an exchange outage. No wallet or account reads. Incoming frames validated but not stored; outgoing requests recorded.',
        },
        null,
        2,
      ) + '\n',
    );
  }
});
