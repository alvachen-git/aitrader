import { test, expect } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { connect, review } from './helpers';
test('reopening the picker and rotating four markets preserves baseline request capacity', async ({
  page,
}) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  await page.goto('/trade');
  await expect(page.getByTestId('market-live')).toHaveAttribute('data-phase', 'live');
  // Dwell long enough to dispatch optional quotes, then reopen within their refresh window.
  for (let i = 0; i < 2; i++) {
    await page.getByTestId('market-selector').click();
    await page.waitForTimeout(250);
    await page.keyboard.press('Escape');
  }
  for (const coin of ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD', 'BTC']) {
    await page.getByTestId('market-selector').click();
    await page.waitForTimeout(250);
    await page.getByRole('dialog').locator(`[data-market="${coin}"]`).click();
    await expect(page.getByTestId('market-selector')).toContainText(coin.replace('xyz:', ''));
    await expect(page.getByTestId('market-live')).toHaveAttribute('data-phase', 'live', {
      timeout: 3000,
    });
  }
  // Five selected-market baselines plus one pair of picker quotes; no budget increases.
  expect(wire.reads.filter((type) => type === 'metaAndAssetCtxs').length).toBeLessThanOrEqual(7);
  expect(wire.writes).toEqual([]);
  expect(wire.forbidden).toEqual([]);
});
for (const width of [1440, 390])
  test(`preview is readable, correctly labelled and cannot sign or send ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 950 });
    const wire = await tradingNetwork(page, '0x38', 'mainnet');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await connect(page);
    await expect(page.locator('body')).toContainText('主網');
    await expect(page.locator('a[href*="drip"]')).toHaveCount(0);
    await review(page);
    await expect(
      page.getByRole('button', { name: '確認送出主網訂單', exact: true }),
    ).toBeDisabled();
    await page.getByRole('button', { name: '關閉訂單預覽', exact: true }).click();
    await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
    await expect(
      page.getByRole('button', { name: '主網預覽 · 交易未啟用', exact: true }),
    ).toBeDisabled();
    await page.screenshot({
      path: `output/playwright/mainnet-preview-wallet-${width}.png`,
      fullPage: true,
    });
    await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({
      path: `output/playwright/mainnet-preview-${width}.png`,
      fullPage: true,
    });
    expect(wire.writes).toEqual([]);
    expect(wire.forbidden).toEqual([]);
    expect(errors).toEqual([]);
    const calls = await page.evaluate(
      () => (window as unknown as { syntheticWallet: { calls: string[] } }).syntheticWallet.calls,
    );
    expect(calls).not.toContain('eth_signTypedData_v4');
  });
test('diagnostic download exports timing aggregates without wallet or order contents', async ({
  page,
}) => {
  await tradingNetwork(page, '0x38', 'mainnet');
  await connect(page);
  await review(page);
  await page.getByRole('button', { name: '關閉訂單預覽', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '匯出診斷', exact: true }).click();
  const download = await downloading;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const json = Buffer.concat(chunks).toString();
  const report = JSON.parse(json);
  expect(report.network).toBe('mainnet');
  expect(report.capability).toBe('preview');
  expect(report.timings['review.visible'].count).toBeGreaterThan(0);
  expect(json).not.toMatch(/0x[a-f0-9]{40}|58000|0.0002|privateKey|signature|cloid/i);
});
