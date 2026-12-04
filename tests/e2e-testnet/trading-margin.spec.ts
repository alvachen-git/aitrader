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
async function review(page: Page, price = '55000', size = '0.001') {
  await page.getByLabel('Limit price', { exact: true }).fill(price);
  await page.getByLabel('Size', { exact: true }).fill(size);
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
}
async function submit(page: Page) {
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeEnabled();
}

for (const mode of ['disabled', 'unifiedAccount'])
  test(`isolated BTC ${mode}: conservative mark reserve, exact funded boundary and signed order`, async ({
    page,
  }) => {
    const wire = await tradingNetwork(page);
    wire.mode = mode;
    wire.marginType = 'isolated';
    wire.leverage = 1;
    // Covers limit notional + fee but not mark notional at 1x.
    wire.funds = '55.02475';
    await connect(page);
    await authorize(page);
    await review(page);
    await expect(page.getByTestId('trade-error')).toContainText('測試網可用資金不足');
    expect(wire.writes).toEqual(['approveAgent']);
    wire.funds = '60.027';
    await review(page);
    const p = page.getByTestId('trade-preview');
    await expect(p).toContainText('逐倉 · 1×');
    await expect(p).toContainText('60.027 USDC');
    if (mode === 'disabled')
      await page.screenshot({
        path: `output/playwright/${process.env.STOCKPERP_MARGIN_QA_LABEL ?? 's2-margin-fix'}-isolated.png`,
        fullPage: true,
      });
    await submit(page);
    await expect(page.getByTestId('journal-row')).toContainText('掛單中');
    expect(wire.writes).toEqual(['approveAgent', 'order']);
    expect(wire.forbidden).toEqual([]);
  });

test('zero isolated funds show faucet guidance beside the form, then recover after refresh', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.marginType = 'isolated';
  wire.funds = '0.0';
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page);
  await expect(page.getByTestId('test-funding')).toContainText('此 DEX 可提取額為 0');
  await expect(page.getByRole('link', { name: '領取測試 USDC（官方水龍頭）' })).toHaveAttribute(
    'href',
    'https://app.hyperliquid-testnet.xyz/drip',
  );
  await review(page);
  const error = page.getByTestId('trade-error');
  await expect(error).toContainText('主網餘額不能用於此頁');
  await expect(page.getByTestId('trade-preview')).toHaveCount(0);
  expect(await error.evaluate((e) => e.closest('aside')?.querySelector('h2')?.textContent)).toBe(
    '交易',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: `output/playwright/${process.env.STOCKPERP_MARGIN_QA_LABEL ?? 's2-margin-fix'}-zero-mobile.png`,
    fullPage: true,
  });
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(error).toContainText('mainnet funds cannot be used here');
  await expect(page.getByTestId('test-funding')).toContainText('zero withdrawable funds');
  wire.funds = '1000';
  await page.getByRole('button', { name: 'Refresh account / recover', exact: true }).click();
  await expect(page.getByTestId('test-funding')).not.toContainText('zero withdrawable funds');
  expect(wire.writes).toEqual([]);
});

for (const change of ['marginType', 'leverage', 'mode'] as const)
  test(`changed ${change} between preview and confirmation requires a fresh review`, async ({
    page,
  }) => {
    const wire = await tradingNetwork(page);
    await connect(page);
    await authorize(page);
    await review(page);
    await expect(page.getByTestId('trade-preview')).toBeVisible();
    if (change === 'marginType') wire.marginType = 'isolated';
    else if (change === 'leverage') wire.leverage = 1;
    else wire.mode = 'unifiedAccount';
    await submit(page);
    await expect(page.getByTestId('trade-error')).toContainText('請重新預覽');
    expect(wire.writes).toEqual(['approveAgent']);
    await expect(page.getByTestId('journal-row')).toHaveCount(0);
  });

test('unified spot funds still bound isolated openings', async ({ page }) => {
  const wire = await tradingNetwork(page);
  wire.mode = 'unifiedAccount';
  wire.marginType = 'isolated';
  wire.spotFunds = '0';
  await connect(page);
  await review(page);
  await expect(page.getByTestId('trade-error')).toContainText('測試網可用資金不足');
  expect(wire.writes).toEqual([]);
});

test('zero withdrawable funds do not block verified isolated reduction', async ({ page }) => {
  const wire = await tradingNetwork(page);
  wire.marginType = 'isolated';
  wire.funds = '0';
  wire.position = 0.0002;
  await connect(page);
  await authorize(page);
  await page.getByRole('tab', { name: '目前持倉', exact: true }).click();
  await page.getByRole('button', { name: '填入減倉草稿', exact: true }).click();
  await review(page, '60000', '0.0002');
  await expect(page.getByTestId('trade-preview')).toContainText('逐倉');
  await submit(page);
  await expect(page.getByTestId('journal-row')).toContainText('已成交');
  expect(wire.position).toBe(0);
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});
