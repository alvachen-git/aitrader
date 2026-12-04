import { expect, test, type Page } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { connect, review, submit } from './helpers';

async function tryReview(page: Page, price = '58000', quantity = '0.0002') {
  await page.getByLabel('Limit price', { exact: true }).fill(price);
  await page.getByLabel('Size', { exact: true }).fill(quantity);
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
}
test('only two owned BTC orders can be active, selected cancels leave existing orders alone', async ({
  page,
}) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  const existing = {
    coin: 'BTC',
    side: 'B' as const,
    limitPx: '57000',
    sz: '0.0002',
    origSz: '0.0002',
    oid: 7000,
    timestamp: Date.now(),
    cloid: '0x' + '1'.repeat(32),
    reduceOnly: false,
  };
  wire.orders.push(existing);
  await connect(page, true);
  await expect(page.getByRole('button', { name: '批量下單', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '撤銷此單', exact: true })).toHaveCount(0);
  await review(page, '50000', '0.0002');
  await submit(page);
  await review(page, '50000', '0.0003');
  await submit(page);
  await tryReview(page);
  await expect(
    page.getByText('本輪最多同時兩筆，合計 30 USD。', { exact: false }).first(),
  ).toBeVisible();
  await page.getByRole('button', { name: '選取本頁（最多 100 筆）', exact: true }).click();
  await page.getByRole('button', { name: '撤銷已選 (2)', exact: true }).click();
  await page.getByRole('button', { name: '確認撤銷已選 (2)', exact: true }).click();
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已撤銷' })).toHaveCount(2);
  expect(wire.orders.map((o) => o.oid)).toEqual([7000]);
  expect(wire.writes).toEqual(['approveAgent', 'order', 'order', 'cancel']);
});
test('out of range and crossing orders are refused at preview', async ({ page }) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  await connect(page, true);
  await tryReview(page, '58000', '0.00026');
  await expect(
    page.getByText('每筆測試委託須為 10–15 USD。', { exact: false }).first(),
  ).toBeVisible();
  await tryReview(page, '60001');
  await expect(page.getByText('請設定不跨價的限價。', { exact: false }).first()).toBeVisible();
  expect(wire.writes).toEqual(['approveAgent']);
});
test('lost response survives reload and blocks additional opening after a fresh session', async ({
  page,
}) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  await connect(page, true);
  wire.loseOrderResponse = true;
  await review(page);
  await submit(page);
  await page.reload();
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用主網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  await tryReview(page);
  await expect(
    page.getByText('有成交或結果待核對，已暫停新增委託。', { exact: false }).first(),
  ).toBeVisible();
  expect(wire.writes.filter((s) => s === 'order')).toHaveLength(1);
});

test('two tabs compete for the last slot in the same account ledger', async ({ page, context }) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  await connect(page, true);
  await review(page);
  await submit(page);
  const sibling = await context.newPage();
  const other = await tradingNetwork(sibling, '0x38', 'mainnet');
  other.agents = wire.agents;
  other.orders = wire.orders;
  other.statuses = wire.statuses;
  other.oid = 9000;
  await connect(sibling, true);
  await Promise.all([review(page, '57900'), review(sibling, '57800')]);
  await Promise.all(
    [page, sibling].map((tab) =>
      tab.getByRole('button', { name: '確認送出主網訂單', exact: true }).click(),
    ),
  );
  await expect
    .poll(() => wire.writes.concat(other.writes).filter((w) => w === 'order').length)
    .toBe(2);
  await expect
    .poll(async () =>
      (
        await Promise.all(
          [page, sibling].map((tab) =>
            tab.getByTestId('operation-feedback').getAttribute('data-phase'),
          ),
        )
      ).sort(),
    )
    .toEqual(['failed', 'open']);
  expect(wire.orders).toHaveLength(2);
});
test('unexpected partial fill freezes new opens but the remaining test order can be canceled', async ({
  page,
}) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  await connect(page, true);
  wire.partial = true;
  await review(page);
  await submit(page);
  await tryReview(page);
  await expect(
    page.getByText('有成交或結果待核對，已暫停新增委託。', { exact: false }).first(),
  ).toBeVisible();
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await expect.poll(() => wire.orders.length).toBe(0);
  expect(wire.position).toBeGreaterThan(0);
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
});
test('queued opening expires before send while an owned order remains cancellable over WebSocket', async ({
  page,
}) => {
  const end = Date.UTC(2040, 0, 1);
  let time = end - 5000;
  await page.clock.setFixedTime(time);
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  wire.now = () => time;
  wire.wsPostSupported = true;
  await connect(page, true);
  await review(page);
  await submit(page);
  expect(wire.orderExpiries).toEqual([end]);
  await review(page, '57900');
  // Hold final account verification after confirmation, then finish it outside the window.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let onChecking!: () => void;
  const checking = new Promise<void>((resolve) => {
    onChecking = resolve;
  });
  await page.route('https://api.hyperliquid.xyz/info', async (route) => {
    if (route.request().postDataJSON()?.type === 'activeAssetData') {
      onChecking();
      await gate;
    }
    await route.fallback();
  });
  await page.getByRole('button', { name: '確認送出主網訂單', exact: true }).click();
  await checking;
  time = end + 1;
  await page.clock.setFixedTime(time);
  release();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'failed');
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await expect.poll(() => wire.orders.length).toBe(0);
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
  expect(wire.wsWrites).toContain('cancel');
});

test('single then two successive orders, verify release and terminal records', async ({ page }) => {
  const wire = await tradingNetwork(page, '0x38', 'mainnet');
  await connect(page, true);
  await review(page);
  await submit(page);
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await expect(page.getByTestId('journal-row')).toContainText('已取消');
  const trialOrders = () =>
    page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open('stockperp-mainnet-execution-v1');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      try {
        const rows = await new Promise<
          { kind: string; trial?: { closed: boolean; paused: boolean }; state: string }[]
        >((res, rej) => {
          const r = db.transaction('work').objectStore('work').getAll();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        return rows
          .filter((w) => w.trial && w.kind === 'order')
          .map((w) => [w.state, w.trial!.closed, w.trial!.paused]);
      } finally {
        db.close();
      }
    });
  await expect.poll(trialOrders, { timeout: 15000 }).toEqual([['released', true, false]]);
  await review(page, '58000');
  await submit(page);
  await review(page, '57900');
  await submit(page);
  await page.getByRole('button', { name: '選取本頁（最多 100 筆）', exact: true }).click();
  await page.getByRole('button', { name: '撤銷已選 (2)', exact: true }).click();
  await page.getByRole('button', { name: '確認撤銷已選 (2)', exact: true }).click();
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已撤銷' })).toHaveCount(2);
  await expect
    .poll(trialOrders, { timeout: 20000 })
    .toEqual(Array(3).fill(['released', true, false]));
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel', 'order', 'order', 'cancel']);
});
