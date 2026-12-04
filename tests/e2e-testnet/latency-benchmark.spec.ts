import { expireSyntheticReadWindow } from '../helpers/rate-window';
import { test, expect } from '@playwright/test';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';
import { selectMarket } from '../helpers/market-selector';

test('fixed 200ms transport benchmark: preview, preflight, receipt and cancellation', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  const rows: Record<string, unknown>[] = [];
  let exchangeStarted = 0,
    exchangeReturned = 0;
  page.on('request', (req) => {
    if (req.url().endsWith('/exchange')) exchangeStarted = Date.now();
  });
  page.on('response', (res) => {
    if (res.url().endsWith('/exchange')) exchangeReturned = Date.now();
  });
  wire.infoDelayMs = wire.exchangeDelayMs = 200;
  for (const coin of ['BTC', 'xyz:NVDA'] as const) {
    if (coin !== 'BTC') await selectMarket(page, coin);
    for (let iteration = 0; iteration < 3; iteration++) {
      await expireSyntheticReadWindow(page);
      await page.getByLabel('Limit price', { exact: true }).fill(coin === 'BTC' ? '59000' : '200');
      await page.getByLabel('Size', { exact: true }).fill(coin === 'BTC' ? '0.0002' : '0.1');
      const review = Date.now();
      await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
      const confirm = page.getByRole('button', { name: '確認送出測試網訂單', exact: true });
      await expect(confirm).toBeEnabled();
      const reviewMs = Date.now() - review;
      const start = Date.now();
      await confirm.click();
      const cancel = page.getByRole('button', { name: '撤銷此單', exact: true });
      await expect(cancel).toBeEnabled();
      const submitted = Date.now();
      const row: Record<string, unknown> = {
        coin,
        iteration,
        reviewMs,
        submitPreflightMs: exchangeStarted - start,
        submitReceiptMs: exchangeReturned - start,
        orderVisibleMs: submitted - start,
      };
      const cancelStart = Date.now();
      await cancel.click();
      await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeEnabled({
        timeout: 30_000,
      });
      if (process.env.STOCKPERP_BENCH_LABEL !== 'baseline') {
        await expect(page.getByTestId('operation-feedback')).toHaveAttribute(
          'data-phase',
          'canceled',
        );
      }
      await expect(cancel).toHaveCount(0);
      rows.push({
        ...row,
        cancelPreflightMs: exchangeStarted - cancelStart,
        cancelReceiptMs: exchangeReturned - cancelStart,
        cancelVisibleMs: Date.now() - cancelStart,
      });
    }
  }
  const dir = process.env.STOCKPERP_QA_DIR ?? 'docs/qa/responsiveness-v1';
  await mkdir(dir, { recursive: true });
  await writeFile(
    `${dir}/${process.env.STOCKPERP_BENCH_LABEL ?? 'candidate'}-benchmark.json`,
    JSON.stringify({ synthetic: true, perRequestDelayMs: 200, samples: rows }, null, 2) + '\n',
  );
  if (process.env.STOCKPERP_BENCH_LABEL !== 'baseline') {
    const baseline = JSON.parse(
      await readFile('docs/qa/responsiveness-v1/baseline-benchmark.json', 'utf8'),
    );
    const median = (values: number[]) =>
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
    for (const coin of ['BTC', 'xyz:NVDA']) {
      const before = median(
        baseline.samples
          .filter((r: { coin: string }) => r.coin === coin)
          .map((r: { submitPreflightMs: number }) => r.submitPreflightMs),
      );
      const after = median(
        rows.filter((r) => r.coin === coin).map((r) => Number(r.submitPreflightMs)),
      );
      expect(after / before, coin + ' median fresh preflight').toBeLessThanOrEqual(0.7);
    }
  }
  expect(wire.forbidden).toEqual([]);
});
