import { test, expect } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { connect, review, submit, reviewBatch } from './helpers';
import { expireSyntheticReadWindow } from '../helpers/rate-window';
for (const width of [1440, 390])
  test(`mainnet signatures, order/cancel history, fills and reduce-only ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 950 });
    const wire = await tradingNetwork(page, '0x38', 'mainnet');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await connect(page, true);
    await review(page);
    await submit(page);
    await expect(page.getByTestId('journal-row')).toContainText('掛單中');
    wire.failBook = true;
    await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
    await expect(page.getByTestId('journal-row')).toContainText('已取消');
    wire.failBook = false;
    await expireSyntheticReadWindow(page, 'mainnet');
    await review(page, '60001');
    await submit(page);
    await expect(page.getByTestId('trade-position')).toContainText('0.0002');
    await page.getByRole('tab', { name: '目前持倉', exact: true }).click();
    await page.getByRole('button', { name: '填入減倉草稿' }).click();
    await review(page, '60000');
    await submit(page);
    expect(wire.position).toBe(0);
    await page.getByRole('tab', { name: '成交記錄', exact: true }).click();
    await expect(page.getByTestId('fill-row')).toHaveCount(2);
    expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel', 'order', 'order']);
    expect(new Set(wire.nonces).size).toBe(wire.nonces.length);
    await page.screenshot({
      path: `output/playwright/mainnet-synthetic-fills-${width}.png`,
      fullPage: true,
    });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    expect(wire.forbidden).toEqual([]);
    expect(errors).toEqual([]);
  });
test('five-child partial rejection and priority batch cancellation retain independent results', async ({
  page,
}) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  wire.rejectBatchIndexes = [1];
  await connect(page, true);
  await reviewBatch(page, 5);
  await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
  await expect(page.getByTestId('batch-result-row')).toHaveCount(5);
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已拒絕' })).toHaveCount(1);
  await page.getByRole('button', { name: '關閉批量視窗', exact: true }).click();
  await page.getByRole('button', { name: '選取本頁（最多 100 筆）', exact: true }).click();
  await page.getByRole('button', { name: '撤銷已選 (4)', exact: true }).click();
  await page.getByRole('button', { name: '確認撤銷已選 (4)', exact: true }).click();
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已撤銷' })).toHaveCount(4);
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
  expect(wire.batchSizes).toEqual([5, 4]);
  expect(wire.forbidden).toEqual([]);
});
test('a mixed cancel receipt resolves siblings while one final status is missing', async ({
  page,
}) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  wire.rejectBatchIndexes = [1];
  await connect(page, true);
  await reviewBatch(page, 5);
  await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
  await expect(page.getByTestId('batch-result-row')).toHaveCount(5);
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已拒絕' })).toHaveCount(1);
  await page.getByRole('button', { name: '關閉批量視窗', exact: true }).click();
  await page.getByRole('button', { name: '選取本頁（最多 100 筆）', exact: true }).click();
  await page.getByRole('button', { name: '撤銷已選 (4)', exact: true }).click();
  wire.fillOnCancel.add(8002);
  wire.hiddenStatus.add(8003);
  await page.getByRole('button', { name: '確認撤銷已選 (4)', exact: true }).click();
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已撤銷' })).toHaveCount(2);
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已成交' })).toHaveCount(1);
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '待核對' })).toHaveCount(1);
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
  expect(wire.batchSizes).toEqual([5, 4]);
  expect(wire.forbidden).toEqual([]);
});
test('lost receipt reload restores mainnet-only journal without automatic approval or resend', async ({
  page,
}) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  wire.loseOrderResponse = true;
  await connect(page, true);
  await reviewBatch(page, 2);
  await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
  await expect.poll(() => wire.writes.filter((w) => w === 'order').length).toBe(1);
  await page.reload();
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await expect(page.getByTestId('journal-row').filter({ hasText: '掛單中' })).toHaveCount(2);
  await expect(page.getByTestId('trade-session')).toContainText('尚無可用');
  expect(wire.writes).toEqual(['approveAgent', 'order']);
  const names = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(names).toContain('stockperp-mainnet-execution-v1');
  expect(names).not.toContain('stockperp-testnet-execution-v1');
});

test('existing mainnet position can be reduced above the opening cap', async ({ page }) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  wire.position = 0.002;
  await connect(page, true);
  await page.getByRole('tab', { name: '目前持倉', exact: true }).click();
  await page.getByRole('button', { name: '填入減倉草稿' }).click();
  await review(page, '60000', '0.002');
  await submit(page);
  expect(wire.position).toBe(0);
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});
