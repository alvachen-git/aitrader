import { selectMarket } from '../helpers/market-selector';
import { test, expect } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';

test('home shows public testnet charts without connecting or signing, and switches market identity', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page).toHaveURL(/\/trade$/);
  await expect(page.getByTestId('market-status')).toContainText(/行情即時|報價快照/);
  await expect(page.locator('.sp-ohlc')).toContainText('Vol');
  await expect(page.locator('.sp-ticket-numbers')).toContainText('—');
  await page.getByLabel('Limit price', { exact: true }).fill('60000');
  await selectMarket(page, 'xyz:NVDA');
  await expect(page.locator('.sp-ticket-market')).toContainText('NVDA');
  await expect(page.getByLabel('Limit price', { exact: true })).toHaveValue('');
  await expect(page.locator('.sp-instrument')).toContainText('xyz:NVDA');
  await expect(page.locator('.sp-ohlc')).toContainText('Vol');
  await page.getByRole('button', { name: '填入買一', exact: false }).click();
  await expect(page.getByLabel('Limit price', { exact: true })).toHaveValue('200');
  wire.failCandles = true;
  await page.getByRole('button', { name: '日線', exact: true }).click();
  await expect(page.getByText('圖表暫時無法更新', { exact: true })).toBeVisible();
  await expect(page.locator('.sp-ohlc')).not.toContainText('Vol');
  wire.failCandles = false;
  await page.getByRole('button', { name: '4小時', exact: true }).click();
  await expect(page.locator('.sp-ohlc')).toContainText('Vol');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole('link', { name: 'Tools', exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { syntheticWallet: { calls: string[] } }).syntheticWallet.calls,
    ),
  ).toEqual([]);
  expect(wire.writes).toEqual([]);
  expect(wire.forbidden).toEqual([]);
  expect(errors).toEqual([]);
});

test('approved terminal layout, account and preview focus, responsive order ticket and records', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 1020 });
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '開啟帳戶面板', exact: true })).toBeFocused();
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.screenshot({ path: 'output/playwright/homepage-v1/account-1440.png' });
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await selectMarket(page, 'xyz:NVDA');
  await page.getByLabel('Limit price', { exact: true }).fill('199');
  await page.getByLabel('Size', { exact: true }).fill('0.1');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
  await page.screenshot({ path: 'output/playwright/homepage-v1/preview-1440.png' });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeFocused();
  expect(wire.writes).toEqual(['approveAgent']);
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await page.getByRole('button', { name: '確認送出測試網訂單' }).click();
  await expect(page.getByRole('button', { name: '撤銷此單' })).toBeVisible();
  await expect(page.locator('.sp-ohlc')).toContainText('Vol');
  for (const [width, height] of [
    [1440, 1020],
    [2112, 1494],
    [1024, 900],
    [768, 1024],
    [390, 844],
    [320, 800],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.screenshot({
      path: `output/playwright/homepage-v1/terminal-${width}.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `overflow at ${width}`,
    ).toBe(true);
    await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '撤銷此單' })).toBeVisible();
  }
  await page.getByRole('tab', { name: /^目前委託/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: '目前持倉', exact: true })).toBeFocused();
  await expect(page.getByRole('tab', { name: '目前持倉', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: '歷史訂單', exact: true })).toBeFocused();
  await expect(page.getByTestId('order-history-row')).toBeVisible();
  await page.getByRole('tab', { name: /^目前委託/ }).click();
  await page.getByRole('button', { name: '撤銷此單' }).click();
  await expect(page.getByTestId('journal-row')).toContainText('已取消');
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
  expect(wire.forbidden).toEqual([]);
  expect(errors).toEqual([]);
});

test('quote freshness expires without mislabeling order synchronization', async ({ page }) => {
  await page.clock.install();
  const wire = await tradingNetwork(page);
  await page.goto('/trade');
  await expect(page.getByTestId('market-status')).toContainText(/行情即時|報價快照/);
  wire.failDisplayQuotes = true;
  await page.clock.fastForward(41000);
  await expect(page.getByTestId('market-status')).toContainText('報價已陳舊');
  await expect(page.getByTestId('execution-live')).toHaveCount(0);
  expect(wire.writes).toEqual([]);
});

test('chart fills released space and market picker remains the single keyboard-accessible entry', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/trade');
  await expect(page.locator('.sp-ohlc')).toContainText('Vol');
  await expect(page.locator('.sp-market-strip, .sp-book-bar, .sp-chart-credit')).toHaveCount(0);
  const chart = page.getByTestId('market-chart');
  const original = (await chart.boundingBox())!;
  const canvasHeight = () =>
    chart
      .locator('canvas')
      .first()
      .evaluate((canvas) => canvas.getBoundingClientRect().height);
  const beforeCanvas = await canvasHeight();
  await page.screenshot({ path: 'output/playwright/chart-workspace-v2/expanded-1440.png' });
  await page.getByRole('button', { name: '收起交易記錄', exact: true }).click();
  await expect(page.locator('#record-panels')).toBeHidden();
  await expect(page.getByRole('button', { name: '展開交易記錄', exact: true })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect
    .poll(async () => (await chart.boundingBox())!.height)
    .toBeGreaterThan(original.height + 100);
  await expect.poll(canvasHeight).toBeGreaterThan(beforeCanvas + 100);
  await expect(page.locator('.sp-ohlc')).toContainText('Vol');
  await page.screenshot({ path: 'output/playwright/chart-workspace-v2/collapsed-1440.png' });
  await page.getByRole('tab', { name: '成交記錄', exact: true }).click();
  await expect(page.locator('#panel-fills')).toBeVisible();
  await expect
    .poll(async () => (await chart.boundingBox())!.height)
    .toBeCloseTo(original.height, 0);
  await page.getByTestId('market-selector').click();
  const search = page.getByRole('textbox', { name: '搜尋市場' });
  await expect(search).toBeFocused();
  await page.screenshot({ path: 'output/playwright/chart-workspace-v2/markets-1440.png' });
  await search.fill('nothing');
  await expect(page.getByText('找不到符合的市場')).toBeVisible();
  await search.fill('nvda');
  await expect(page.getByRole('dialog').locator('[data-market]')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('dialog').locator('[data-market]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('market-selector')).toContainText('NVDA');
  await expect(page.getByTestId('market-selector')).toBeFocused();
  await expect(page.locator('.sp-ticket-market')).toContainText('NVDA');
  await expect(page.getByLabel('Limit price', { exact: true })).toHaveValue('');
  await page.getByTestId('market-selector').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('market-selector')).toBeFocused();
  await expect(page.getByRole('link', { name: 'TradingView Lightweight Charts™' })).toBeVisible();
  await expect(
    page.locator('.sp-ticket-quotes').getByRole('button', { name: /^填入買一/ }),
  ).toBeEnabled();
  for (const width of [1920, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width > 1000 ? 900 : 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `overflow at ${width}`,
    ).toBe(true);
    await page.getByTestId('market-selector').click();
    await expect(page.getByRole('textbox', { name: '搜尋市場' })).toBeFocused();
    expect(
      await page.getByRole('dialog').evaluate((node) => {
        const r = node.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth;
      }),
    ).toBe(true);
    if (width === 390)
      await page.screenshot({ path: 'output/playwright/chart-workspace-v2/markets-390.png' });
    await page.keyboard.press('Escape');
    if (width === 390)
      await page.screenshot({
        path: 'output/playwright/chart-workspace-v2/terminal-390.png',
        fullPage: true,
      });
  }
  expect(wire.writes).toEqual([]);
  expect(wire.forbidden).toEqual([]);
  expect(errors).toEqual([]);
});
