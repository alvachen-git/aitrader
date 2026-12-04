import { selectMarket } from '../helpers/market-selector';
import { expect, test, type Page } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension, syntheticAddress } from '../helpers/signing';

const fill = (coin = 'BTC', tid = 1) => ({
  coin,
  px: '60001',
  sz: '0.0002',
  side: 'B',
  time: Date.now() - 1000,
  startPosition: '0',
  dir: 'Open Long',
  closedPnl: '0',
  hash: 'synthetic',
  oid: 9000 + tid,
  crossed: true,
  fee: '0.00540009',
  tid,
  feeToken: 'USDC',
});
async function connect(page: Page) {
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeEnabled();
}

test('exchange trade history includes external fills, deduplicates and filters exact markets across reconnect', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  const btc = fill(),
    nvda = { ...fill('xyz:NVDA', 2), px: '200', sz: '0.1' };
  wire.fills = [btc, btc, nvda];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await connect(page);
  await page.getByRole('button', { name: '查看成交記錄', exact: true }).click();
  await expect(page.getByTestId('fill-row')).toHaveCount(1);
  await expect(page.getByTestId('fill-row')).toContainText('60001');
  await expect(page.getByTestId('fill-row')).toContainText('12.0002');
  await expect(page.getByTestId('fill-row')).toContainText('0.00540009 USDC');
  await expect(page.getByTestId('journal-row')).toHaveCount(0);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole('tab', { name: '成交記錄', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `output/playwright/trade-records-v1/fills-${width}.png`,
      fullPage: true,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await selectMarket(page, 'xyz:NVDA');
  await expect(page.getByTestId('fill-row')).toContainText('xyz:NVDA');
  await expect(page.getByTestId('fill-row')).not.toContainText('60001');
  await page.reload();
  await connect(page);
  await page.getByRole('tab', { name: '成交記錄', exact: true }).click();
  await expect(page.getByTestId('fill-row')).toHaveCount(1);
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByRole('button', { name: '斷開連接', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('fill-row')).toHaveCount(0);
  expect(wire.writes).toEqual([]);
  expect(wire.forbidden).toEqual([]);
  expect(errors).toEqual([]);
});

test('failed history keeps previous rows, recovers and new external fill push updates without a local intent', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  wire.fills = [fill()];
  await connect(page);
  await page.getByRole('tab', { name: '成交記錄', exact: true }).click();
  await expect(page.getByTestId('fill-row')).toHaveCount(1);
  wire.failRecentFills = true;
  await page.getByRole('button', { name: '更新成交', exact: true }).click();
  await expect(page.getByText('更新失敗，以下保留上次成交記錄。請稍後重試。')).toBeVisible();
  await expect(page.getByTestId('fill-row')).toHaveCount(1);
  wire.failRecentFills = false;
  await page.getByRole('button', { name: '更新成交', exact: true }).click();
  await expect(page.getByText('更新失敗，以下保留上次成交記錄。請稍後重試。')).toHaveCount(0);
  const next = { ...fill('BTC', 3), fee: '-0.0001' };
  wire.fills.push(next);
  wire.sockets
    .at(-1)!
    .send(
      JSON.stringify({ channel: 'userFills', data: { user: syntheticAddress, fills: [next] } }),
    );
  await expect(page.getByTestId('fill-row')).toHaveCount(2, { timeout: 15000 });
  await expect(page.getByTestId('fill-row').first()).toContainText('-0.0001 USDC');
  await expect(page.getByTestId('journal-row')).toHaveCount(0);
  expect(wire.writes).toEqual([]);
});

test('accepted order unlocks immediately while account refresh is slow, with a separate fills view', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  await page.getByLabel('Limit price', { exact: true }).fill('60001');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('https://api.hyperliquid-testnet.xyz/info', async (route) => {
    if (
      wire.writes.includes('order') &&
      route.request().postDataJSON().type === 'clearinghouseState'
    )
      await wait;
    await route.fallback();
  });
  try {
    await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
    await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeEnabled({
      timeout: 3000,
    });
    await expect(page.getByText('訂單狀態：已成交', { exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '成交記錄', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByTestId('fill-row')).toHaveCount(1);
    expect(wire.writes).toEqual(['approveAgent', 'order']);
  } finally {
    release();
  }
  await expect(page.getByTestId('trade-position')).toContainText('0.0002');
});
