import { expect, test } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';
import { selectMarket } from '../helpers/market-selector';

test('live public market, collapsible depth, price selection, deduplication and market isolation', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/trade');
  await expect(page.getByTestId('market-live')).toContainText('LIVE');
  await expect(page.getByTestId('depth-panel')).toHaveCount(0);
  const original = (await page.getByTestId('market-chart').boundingBox())!;
  await page.getByRole('button', { name: '開啟盤口', exact: true }).click();
  await expect(page.getByTestId('depth-panel')).toBeVisible();
  await expect(page.getByRole('button', { name: '填入限價 60000', exact: true })).toBeInViewport();
  await expect(page.getByRole('button', { name: '填入限價 60002', exact: true })).toBeInViewport();
  const docked = (await page.getByTestId('market-chart').boundingBox())!;
  expect(original.width - docked.width).toBeCloseTo(240, 0);
  expect(docked.height).toBeCloseTo(original.height, 0);
  await page.getByRole('button', { name: '填入限價 60003', exact: true }).click();
  await expect(page.getByLabel('Limit price', { exact: true })).toHaveValue('60003');
  expect(wire.writes).toEqual([]);
  await expect
    .poll(() => page.evaluate(() => performance.getEntriesByName('stockperp.market.render').length))
    .toBeGreaterThan(0);
  await page.screenshot({ path: 'output/playwright/experience-v1/depth-1440.png' });
  await page.getByRole('tab', { name: '市場成交', exact: true }).click();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: '盤口', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const trade = {
    coin: 'BTC',
    px: '60002',
    sz: '0.0001',
    side: 'B',
    time: Date.now(),
    tid: 9,
    hash: 'synthetic',
  };
  wire.marketSockets.at(-1)!.send(JSON.stringify({ channel: 'trades', data: [trade, trade] }));
  await expect(page.locator('.sp-depth-trade')).toHaveCount(1);
  await selectMarket(page, 'xyz:NVDA');
  await expect(page.getByTestId('market-live')).toContainText('LIVE');
  await expect(page.locator('.sp-depth-trade')).toHaveCount(0);
  await page.getByRole('tab', { name: '盤口', exact: true }).click();
  await expect(page.getByRole('button', { name: '填入限價 201', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '關閉盤口', exact: true }).click();
  expect((await page.getByTestId('market-chart').boundingBox())!.width).toBeCloseTo(
    original.width,
    0,
  );
  expect(wire.forbidden).toEqual([]);
});

test('public feed degrades on silence and reconnects without interfering with order sync', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await expect(page.getByTestId('execution-live')).toContainText('LIVE');
  wire.pauseMarket = true;
  await expect(page.getByTestId('market-live')).toContainText('降級更新', { timeout: 8000 });
  await expect(page.getByTestId('execution-live')).toContainText('LIVE');
  wire.marketSockets.at(-1)!.close();
  wire.pauseMarket = false;
  await expect(page.getByTestId('market-live')).toContainText('LIVE', { timeout: 15000 });
  expect(wire.writes).toEqual([]);
});

test('mobile depth drawer, keyboard dismissal, no overflow and percent reduction controls', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.position = -0.001;
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await page.getByRole('tab', { name: '目前持倉', exact: true }).click();
  await expect(page.getByTestId('trade-position')).toContainText('-0.001');
  await expect(page.locator('.sp-position-metrics')).toContainText('-0.12');
  await page.getByRole('button', { name: '25%', exact: true }).click();
  await expect(page.getByLabel('Reduction size', { exact: true })).toHaveValue('0.00025');
  await page.getByRole('button', { name: '填入減倉草稿', exact: true }).click();
  await expect(page.getByLabel('Size', { exact: true })).toHaveValue('0.00025');
  await expect(page.getByRole('checkbox', { name: '僅減倉', exact: true })).toBeChecked();
  await page.getByLabel('Reduction size', { exact: true }).fill('0.00001');
  await expect(page.getByRole('button', { name: '填入減倉草稿', exact: true })).toBeDisabled();
  await page.getByTestId('trade-position').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'output/playwright/experience-v1/position-1440.png' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole('button', { name: '開啟盤口', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `output/playwright/experience-v1/depth-${width}.png` });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '開啟盤口', exact: true })).toBeFocused();
  }
  expect(wire.writes).toEqual([]);
});
