import { test, expect, type Page } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';
import { selectMarket } from '../helpers/market-selector';
async function connect(page: Page, enabled = true) {
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  if (enabled) {
    await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
    await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  } else await page.keyboard.press('Escape');
}
async function order(page: Page) {
  await page.getByLabel('Limit price', { exact: true }).fill('59000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
}
function external(oid: number, coin = 'BTC', status = 'canceled') {
  return {
    order: {
      coin,
      side: 'B' as const,
      limitPx: '59000',
      sz: '0.0002',
      origSz: '0.0002',
      oid,
      timestamp: Date.now() - 1000,
      cloid: '0x' + oid.toString(16).padStart(32, '0'),
      reduceOnly: false,
    },
    status,
    statusTimestamp: Date.now(),
  };
}
test('canceled orders include exchange history, filter/pagination and failures never become an empty history', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  for (let n = 1; n <= 70; n++)
    wire.statuses.set(
      n,
      external(n, n === 1 ? 'xyz:NVDA' : 'BTC', n === 2 ? 'filled' : 'canceled'),
    );
  await connect(page, false);
  await page.getByRole('tab', { name: '歷史訂單', exact: true }).click();
  await expect(page.getByTestId('order-history-row')).toHaveCount(50);
  await page.getByRole('button', { name: '已撤銷', exact: true }).click();
  await expect(page.getByTestId('order-history-row').first()).toHaveAttribute(
    'data-state',
    'canceled',
  );
  await page.getByRole('button', { name: '下一頁', exact: true }).click();
  await expect(page.getByTestId('order-history-row')).toHaveCount(18);
  wire.failOrderHistory = true;
  await page.getByRole('button', { name: '更新訂單', exact: true }).click();
  await expect(page.getByText('訂單歷史更新失敗，已保留可用記錄。請稍後重試。')).toBeVisible();
  await expect(page.getByTestId('order-history-row')).toHaveCount(18);
  await selectMarket(page, 'xyz:NVDA');
  await expect(page.getByTestId('order-history-row')).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 900 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await page.screenshot({
    path: 'output/playwright/responsiveness-v2/order-history-mobile.png',
    fullPage: true,
  });
  expect(wire.writes).toEqual([]);
});
test('order report paints before slow HTTP receipt/account reads and cancellation is immediately discoverable', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await connect(page);
  wire.pushBeforeReceipt = true;
  wire.receiptDelayMs = 3500;
  await order(page);
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open', {
    timeout: 1500,
  });
  await expect(page.getByTestId('execution-order')).toHaveCount(1);
  wire.delays.clearinghouseState = 10_000;
  const record = wire.statuses.get(wire.oid)!;
  record.status = 'canceled';
  record.statusTimestamp = Date.now();
  wire.orders = [];
  const frame = JSON.stringify({ channel: 'orderUpdates', data: [record] });
  wire.sockets.forEach((s) => {
    s.send(frame);
    s.send(frame);
  });
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'canceled', {
    timeout: 1000,
  });
  // The late open HTTP receipt must not restore either the canceled row or its old status text.
  await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeEnabled({
    timeout: 5000,
  });
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'canceled');
  await page.getByRole('tab', { name: '歷史訂單', exact: true }).click();
  await expect(page.getByTestId('order-history-row')).toHaveCount(1);
  await expect(page.getByTestId('order-history-row')).toHaveAttribute('data-state', 'canceled');
  await expect(page.getByText('訂單狀態：掛單中', { exact: true })).toHaveCount(0);
  const rowBox = await page.getByTestId('order-history-row').boundingBox();
  expect(rowBox).not.toBeNull();
  expect(rowBox!.y + rowBox!.height).toBeLessThan(page.viewportSize()!.height - 30);
  await page.screenshot({
    path: 'output/playwright/responsiveness-v2/order-history-desktop.png',
    fullPage: true,
  });
  expect(wire.writes).toEqual(['approveAgent', 'order']);
  const samples = await page.evaluate(() =>
    performance.getEntriesByName('stockperp.order.push.visible').map((e) => e.duration),
  );
  expect(samples.length).toBeGreaterThan(0);
  expect(Math.max(...samples)).toBeLessThan(150);
});
test('warm WebSocket sends signed submit/cancel once; a lost reply never falls back to HTTP', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.wsPostSupported = true;
  await connect(page);
  await order(page);
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'canceled');
  expect(wire.wsWrites).toEqual(['order', 'cancel']);
  wire.unknownOrder = true;
  await order(page);
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'confirming');
  expect(wire.wsWrites).toEqual(['order', 'cancel', 'order']);
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel', 'order']);
  expect(wire.forbidden).toEqual([]);
});
test('account invalidation clears pushed/history data and pending history cannot repopulate it', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.statuses.set(1, external(1));
  await connect(page, false);
  await page.getByRole('tab', { name: '歷史訂單', exact: true }).click();
  await expect(page.getByTestId('order-history-row')).toHaveCount(1);
  wire.delays.historicalOrders = 1000;
  await page.getByRole('button', { name: '更新訂單', exact: true }).click();
  await page.evaluate(() =>
    (
      window as unknown as { syntheticWallet: { emit(n: string, v: unknown): void } }
    ).syntheticWallet.emit('accountsChanged', ['0x' + '2'.repeat(40)]),
  );
  await expect(page.getByTestId('order-history-row')).toHaveCount(0);
  await expect(page.getByText('連接錢包後查看歷史訂單。')).toBeVisible();
});
