import { expect, test } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mockTerminal } from '../helpers/browser-market';
import { mockWallet } from '../helpers/browser-account';
import {
  assessTerminalSamples,
  resourceLimits,
  type TerminalSample,
} from '../../scripts/terminal-evidence';

test('60 minute connected synthetic terminal retains bounded resources and closes both sockets', async ({
  page,
  context,
}) => {
  const started = Date.now(),
    directory = join(
      'docs/qa/s1-07/connected',
      new Date(started).toISOString().replaceAll(':', '-') + '-' + randomUUID().slice(0, 8),
    );
  await mkdir(directory, { recursive: true });
  const file = join(directory, 'events.ndjson');
  await writeFile(file, '', { flag: 'wx' });
  const hash = createHash('sha256');
  let bytes = 0;
  const samples: TerminalSample[] = [],
    errors: string[] = [];
  const record = (event: Record<string, unknown>) => {
    const line = JSON.stringify({ atMs: Date.now(), ...event }) + '\n';
    appendFileSync(file, line);
    hash.update(line);
    bytes += Buffer.byteLength(line);
  };
  const paths = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { encoding: 'utf8' },
  )
    .split('\0')
    .filter(
      (p) =>
        p &&
        /^(apps|packages)\/|^tests\/(helpers|soak)\/|^scripts\/terminal-evidence.ts$|^pnpm-lock.yaml$/.test(
          p,
        ),
    );
  const sourceFiles = await Promise.all(
    paths.sort().map(async (path) => ({
      path,
      sha256: createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    })),
  );
  const wire = await mockTerminal(page);
  await mockWallet(page);
  const cdp = await context.newCDPSession(page);
  page.on('pageerror', () => {
    errors.push('PAGE_ERROR');
    record({ kind: 'error', reason: 'PAGE_ERROR' });
  });
  let lastGc = -1,
    lastProgress = -1,
    complete = false,
    cleaned = false;
  try {
    await page.goto('/trade/xyz/NVDA');
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
    await page.getByLabel('Wallet provider').selectOption({ label: 'MetaMask' });
    await page.getByRole('button', { name: 'Connect (read only)', exact: true }).click();
    await expect(page.getByRole('dialog').getByText('Connected', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByTestId('terminal-account-mode')).toContainText('standard');
    await expect(page.getByTestId('terminal-connection')).toContainText('Live');
    await page.getByTestId('observation-size').fill('1');
    await page.getByTestId('observation-notional').fill('10000');
    const start = performance.now();
    while (true) {
      const elapsed = performance.now() - start,
        collected = Math.floor(elapsed / 300000) > lastGc;
      if (collected) {
        await cdp.send('HeapProfiler.collectGarbage');
        lastGc = Math.floor(elapsed / 300000);
      }
      const [heap, dom, ui] = await Promise.all([
        cdp.send('Runtime.getHeapUsage'),
        cdp.send('Memory.getDOMCounters'),
        page.evaluate(() => {
          const d = document.querySelector<HTMLElement>(
            '[data-testid=terminal-diagnostics]',
          )!.dataset;
          return {
            state: document.querySelector('[data-testid=terminal-connection]')!.textContent!.trim(),
            coin: document
              .querySelector('[data-testid=terminal-orderbook]')!
              .getAttribute('data-coin')!,
            weight: Number(d.weight),
            requests: Number(d.requests),
            retries: Number(d.retries),
            generation: Number(d.generation),
            reconnects: Number(d.reconnects),
            invalidFrames: Number(d.invalidFrames),
            timers: Number(d.timers),
            quoteSubscriptions: Number(d.quoteSubscriptions),
            accountSubscriptions: Number(d.accountSubscriptions),
            bookAgeMs: d.bookAge ? Number(d.bookAge) : null,
            bookHealth: d.bookHealth!,
            contextAgeMs: d.contextAge ? Number(d.contextAge) : null,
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
        sockets: wire.open.size,
        subscriptionCount: [...wire.desired.values()].reduce((n, s) => n + s.size, 0),
      };
      record(sample);
      samples.push(sample);
      const minute = Math.floor(elapsed / 60000);
      if (minute !== lastProgress) {
        lastProgress = minute;
        console.log(
          JSON.stringify({
            kind: 'synthetic-connected',
            directory,
            minute,
            sockets: sample.sockets,
            subscriptions: sample.subscriptionCount,
            heapMiB: Math.round((heap.usedSize / 1048576) * 10) / 10,
          }),
        );
      }
      if (elapsed >= 3600000) {
        complete = true;
        break;
      }
      await page.waitForTimeout(5000);
    }
    const methods = await page.evaluate(() =>
      (window as unknown as { walletTest: { calls: { method: string }[] } }).walletTest.calls.map(
        (c) => c.method,
      ),
    );
    expect(
      methods.every((method) =>
        ['eth_requestAccounts', 'eth_accounts', 'eth_chainId'].includes(method),
      ),
    ).toBe(true);
    expect(wire.maxSockets).toBeLessThanOrEqual(2);
    await page.goto('/account');
    await expect.poll(() => wire.open.size).toBe(0);
    cleaned = true;
    record({
      kind: 'cleanup',
      sockets: wire.open.size,
      subscriptions: [...wire.desired.values()].reduce((n, s) => n + s.size, 0),
      walletMethods: [...new Set(methods)],
    });
  } catch (cause) {
    errors.push('SOAK_ABORTED');
    record({ kind: 'error', reason: 'SOAK_ABORTED' });
    throw cause;
  } finally {
    const assessment = assessTerminalSamples(samples, 3600, true),
      result =
        complete && cleaned && !errors.length && !assessment.issues.length
          ? 'PASS'
          : complete
            ? 'FAIL'
            : 'INCOMPLETE';
    await writeFile(
      join(directory, 'manifest.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          kind: 'synthetic-connected-terminal-browser',
          requestedSeconds: 3600,
          sourceFiles,
          buildId: (await readFile('apps/web/.next/BUILD_ID', 'utf8')).trim(),
          startedAtUtc: new Date(started).toISOString(),
          completedAtUtc: new Date().toISOString(),
          resourceLimits,
          file: 'events.ndjson',
          bytes,
          sha256: hash.digest('hex'),
          result,
          assessment,
          errors,
          limits:
            'All wallet, HTTP and WS responses are synthetic. Wall-clock browser resource observation only; does not constitute real-wallet or account acceptance.',
        },
        null,
        2,
      ) + '\n',
    );
    expect(result, JSON.stringify(assessment)).toBe('PASS');
  }
});
