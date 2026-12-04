import { expect, test, type Page } from '@playwright/test';
import { mockSigningExtension } from '../helpers/signing';
import { tradingNetwork } from '../helpers/trading';
async function connect(page: Page) {
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await page.getByText('資金來源與測試幣', { exact: true }).click();
  await expect(page.getByTestId('test-funding')).toBeVisible();
}
async function authorize(page: Page) {
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
}
async function review(page: Page) {
  await page.getByLabel('Limit price', { exact: true }).fill('55000');
  await page.getByLabel('Size', { exact: true }).fill('0.0005');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
}
test('Unified funded Spot + zero DEX balance displays the right source and permits isolated BTC order', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.mode = 'unifiedAccount';
  wire.marginType = 'isolated';
  wire.leverage = 1;
  wire.funds = '0.0';
  wire.spotFunds = '1000';
  wire.spotHold = '100';
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page);
  await expect(page.getByTestId('trade-funds')).toContainText('900 USDC');
  await expect(page.getByTestId('funding-source')).toContainText('Spot（Unified');
  await expect(page.getByTestId('test-funding')).not.toContainText('此 DEX 可提取額為 0');
  await authorize(page);
  await review(page);
  await expect(page.getByTestId('trade-preview')).toContainText('27.5 USD');
  await expect(page.getByTestId('trade-preview')).toContainText('已核對可用額：900 USDC');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: `output/playwright/${process.env.STOCKPERP_FUNDS_QA_LABEL ?? 's2-unified-funds'}-preview-mobile.png`,
    fullPage: true,
  });
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('journal-row')).toContainText('掛單中');
  expect(wire.writes).toEqual(['approveAgent', 'order']);
  expect(wire.forbidden).toEqual([]);
});
test('Standard zero DEX funds stay blocked; unavailable Unified Spot remains unknown without fallback', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.funds = '0.0';
  wire.spotFunds = '1000';
  await connect(page);
  await expect(page.getByTestId('funding-source')).toContainText('Standard');
  await review(page);
  await expect(page.getByTestId('trade-error')).toContainText('測試網可用資金不足');
  wire.mode = 'unifiedAccount';
  wire.funds = '1000';
  wire.failSpot = true;
  await page.getByRole('button', { name: '更新帳戶 / 查詢恢復', exact: true }).click();
  await expect(page.getByTestId('trade-funds')).toContainText('未知');
  await expect(page.getByTestId('test-funding')).toContainText('未知餘額不代表 0');
  await expect(page.getByTestId('test-funding')).not.toContainText('此 DEX 可提取額為 0');
  await review(page);
  await expect(page.getByTestId('trade-preview')).toHaveCount(0);
  expect(wire.writes).toEqual([]);
});
test('Unified held funds are excluded and refreshed again before sending', async ({ page }) => {
  const wire = await tradingNetwork(page);
  wire.mode = 'unifiedAccount';
  wire.funds = '0';
  wire.spotFunds = '1000';
  wire.spotHold = '999';
  await connect(page);
  await authorize(page);
  await review(page);
  await expect(page.getByTestId('trade-error')).toContainText('測試網可用資金不足');
  wire.spotHold = '0';
  await review(page);
  await expect(page.getByTestId('trade-preview')).toBeVisible();
  wire.spotHold = '1000';
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('trade-error')).toContainText('測試網可用資金不足');
  expect(wire.writes).toEqual(['approveAgent']);
});
