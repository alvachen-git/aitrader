import { expireSyntheticReadWindow } from '../helpers/rate-window';
import { selectMarket } from '../helpers/market-selector';
import { expect, test, type Page } from '@playwright/test';
import { mockSigningExtension } from '../helpers/signing';
import { tradingNetwork } from '../helpers/trading';
async function connect(page: Page, coin = 'xyz:NVDA') {
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await page.getByText('資金來源與測試幣', { exact: true }).click();
  await expect(page.getByTestId('test-funding')).toBeVisible();
  await selectMarket(page, coin);
  await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeEnabled();
}
async function authorize(page: Page) {
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
}
async function review(page: Page, price = '190', size = '0.1') {
  await page.getByLabel('Limit price', { exact: true }).fill(price);
  await page.getByLabel('Size', { exact: true }).fill(size);
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
}
async function submit(page: Page) {
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeEnabled();
}
for (const [coin, width, mode] of [
  ['xyz:NVDA', 1440, 'disabled'],
  ['xyz:TSLA', 390, 'unifiedAccount'],
  ['xyz:AMD', 390, 'disabled'],
] as const)
  test(`${coin} ${mode}: rest, cancel, fill, reduce and recover ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const wire = await tradingNetwork(page);
    wire.mode = mode;
    if (mode === 'unifiedAccount') {
      wire.funds = '0';
      wire.spotFunds = '1000';
    }
    wire.marginType = coin === 'xyz:AMD' ? 'isolated' : 'cross';
    await mockSigningExtension(page);
    await connect(page, coin);
    await authorize(page);
    await review(page);
    await expect(page.getByTestId('xyz-checks')).toContainText('公開檢查通過');
    await expect(page.getByTestId('trade-preview')).toContainText('0.018 USDC');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `output/playwright/${process.env.STOCKPERP_XYZ_QA_LABEL ?? 's2-xyz'}-${coin.split(':')[1]}-${width}.png`,
      fullPage: true,
    });
    await submit(page);
    await expect(page.getByTestId('journal-row')).toContainText(coin + ' · 掛單中');
    wire.failXyz = true;
    wire.failBook = true;
    await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
    await expect(page.getByTestId('journal-row')).toContainText('已取消');
    wire.failXyz = false;
    wire.failBook = false;
    await expireSyntheticReadWindow(page);
    await review(page, '201');
    await submit(page);
    await expect(page.getByTestId('trade-position')).toContainText(coin + ' · 0.1');
    await page.getByRole('tab', { name: '目前持倉', exact: true }).click();
    await page.getByRole('button', { name: '填入減倉草稿' }).click();
    wire.failXyz = true;
    wire.failBook = true;
    await expireSyntheticReadWindow(page);
    await review(page, '200');
    await submit(page);
    await expect(page.getByTestId('journal-row')).toHaveCount(3);
    expect(wire.position).toBe(0);
    expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel', 'order', 'order']);
    await expireSyntheticReadWindow(page);
    await connect(page, coin);
    await expect(page.getByTestId('journal-row')).toHaveCount(3);
    expect(wire.writes).toHaveLength(5);
    expect(wire.forbidden).toEqual([]);
  });
for (const check of ['cap', 'oracle', 'read-failure'] as const)
  test(`XYZ ${check} after preview blocks dispatch; fresh rules cannot be bypassed`, async ({
    page,
  }) => {
    const wire = await tradingNetwork(page);
    await mockSigningExtension(page);
    await connect(page);
    await authorize(page);
    await review(page);
    await expect(page.getByTestId('trade-preview')).toBeVisible();
    if (check === 'cap') wire.xyzAtCap = true;
    if (check === 'oracle') wire.xyzOracle = '400';
    if (check === 'read-failure') wire.failXyz = true;
    await submit(page);
    await expect(page.getByTestId('trade-error')).toContainText(
      check === 'cap' ? '持倉上限' : check === 'oracle' ? '偏離超過 20%' : '無法核對 XYZ',
    );
    expect(wire.writes).toEqual(['approveAgent']);
    expect(wire.forbidden).toEqual([]);
  });
test('AMD cross margin explains the isolated requirement without changing wallet/account settings', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page, 'xyz:AMD');
  await review(page);
  await expect(page.getByTestId('trade-error')).toContainText('此市場只支援逐倉');
  expect(wire.writes).toEqual([]);
});
test('XYZ exchange rejection is recorded; no automatic retry on refresh', async ({ page }) => {
  const wire = await tradingNetwork(page);
  wire.rejectOrder = true;
  await mockSigningExtension(page);
  await connect(page);
  await authorize(page);
  await review(page);
  await submit(page);
  await expect(page.getByTestId('journal-row')).toContainText('交易所已拒絕此單');
  await expireSyntheticReadWindow(page);
  await connect(page);
  await expect(page.getByTestId('journal-row')).toContainText('被拒絕');
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});
test('XYZ lost partial-fill reply recovers by full coin identity and deduplicates fills', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.partial = true;
  wire.loseOrderResponse = true;
  await mockSigningExtension(page);
  await connect(page);
  await authorize(page);
  await review(page);
  await submit(page);
  await expect(page.getByTestId('trade-error')).toContainText('訂單結果未知');
  wire.fills.push(...wire.fills);
  await expireSyntheticReadWindow(page);
  await connect(page);
  await expect(page.getByTestId('journal-row')).toContainText('xyz:NVDA · 部分成交');
  await expect(page.getByTestId('journal-row')).toContainText('0.05 / 0.1');
  await expect(page.getByTestId('trade-position')).toContainText('xyz:NVDA · 0.05');
  expect(wire.writes).toEqual(['approveAgent', 'order']);
  expect(wire.forbidden).toEqual([]);
});
