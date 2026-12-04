import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';
async function connect(page: Page) {
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
}
async function review(page: Page, count: number, captureEditor = false) {
  await page.getByRole('button', { name: '批量下單', exact: true }).click();
  await page.getByText('貼上多筆訂單', { exact: true }).click();
  await page
    .getByLabel('Batch paste', { exact: true })
    .fill(Array.from({ length: count }, () => 'buy,58000,0.0002').join('\n'));
  await page.getByRole('button', { name: '套用訂單', exact: true }).click();
  if (captureEditor) {
    await page.screenshot({ path: 'output/playwright/batch-editor-desktop.png' });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        .toBe(true);
      await expect(page.getByLabel('Batch price 1', { exact: true })).toBeVisible();
      await page.screenshot({ path: `output/playwright/batch-editor-${width}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  await page.getByRole('button', { name: '預覽整批', exact: true }).click();
  await expect(page.getByTestId('batch-review')).toContainText(`${count} 筆`);
}
async function records(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('stockperp-testnet-execution-v1');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const result = await new Promise<
      {
        data: {
          nonce: number;
          phase: string;
          batch?: { id: string; index: number; count: number };
          cloid?: string;
        };
      }[]
    >((resolve) => {
      const r = db.transaction('records').objectStore('records').getAll();
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    return result;
  });
}
for (const count of [10, 50, 100])
  test(`${count} orders/cancels use one signed envelope each and independent results`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const wire = await tradingNetwork(page);
    wire.funds = '50000';
    wire.wsPostSupported = count === 100;
    await connect(page);
    await review(page, count, count === 10);
    const before = wire.reads.length,
      started = Date.now();
    await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
    await expect(page.getByTestId('batch-result-row')).toHaveCount(count, { timeout: 20000 });
    await expect(page.getByTestId('batch-result-row').filter({ hasText: '掛單中' })).toHaveCount(
      count,
    );
    const receiptMs = Date.now() - started;
    expect(wire.writes.filter((w) => w === 'order')).toHaveLength(1);
    expect(wire.batchSizes).toEqual([count]);
    const stored = (await records(page)).map((r) => r.data).filter((r) => r.cloid);
    expect(new Set(stored.map((r) => r.nonce)).size).toBe(1);
    expect(new Set(stored.map((r) => r.cloid)).size).toBe(count);
    const preflightReads = wire.reads.slice(before).filter((r) => r === 'activeAssetData').length;
    expect(preflightReads).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: '關閉批量視窗', exact: true }).click();
    await page.getByRole('button', { name: '選取本頁（最多 100 筆）', exact: true }).click();
    await page.getByRole('button', { name: `撤銷已選 (${count})`, exact: true }).click();
    await page.getByRole('button', { name: `確認撤銷已選 (${count})`, exact: true }).click();
    await expect(page.getByTestId('batch-result-row')).toHaveCount(count);
    await expect(page.getByTestId('batch-result-row').filter({ hasText: '已撤銷' })).toHaveCount(
      count,
      { timeout: 45000 },
    );
    expect(wire.writes.filter((w) => w === 'cancel')).toHaveLength(1);
    expect(wire.batchSizes).toEqual([count, count]);
    if (count === 100) expect(wire.wsWrites).toEqual(['order', 'cancel']);
    expect(wire.forbidden).toEqual([]);
    await mkdir('docs/qa/batch-execution', { recursive: true });
    await writeFile(
      `docs/qa/batch-execution/fixture-${count}.json`,
      JSON.stringify(
        {
          count,
          receiptMs,
          preflightReads,
          writes: wire.writes,
          batchSizes: wire.batchSizes,
          environment: 'Chromium synthetic wallet and exchange; not testnet latency',
        },
        null,
        2,
      ),
    );
  });
test('partial item failure is visible, no whole-batch success, and narrow layout stays usable', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.rejectBatchIndexes = [1, 3];
  await connect(page);
  await review(page, 10);
  await page.getByRole('button', { name: '確認送出整批', exact: true }).dblclick();
  await expect(page.getByTestId('batch-result-row')).toHaveCount(10);
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已拒絕' })).toHaveCount(2);
  expect(wire.writes.filter((w) => w === 'order')).toHaveLength(1);
  await page.screenshot({ path: 'output/playwright/batch-desktop.png' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({ path: `output/playwright/batch-${width}.png` });
  }
  await page.getByRole('button', { name: '關閉批量視窗', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  wire.rejectCancelIndexes = [1];
  await page.getByRole('button', { name: '選取本頁（最多 100 筆）', exact: true }).click();
  await page.getByRole('button', { name: '撤銷已選 (8)', exact: true }).click();
  await page.getByRole('button', { name: '確認撤銷已選 (8)', exact: true }).click();
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已拒絕' })).toHaveCount(1);
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '已撤銷' })).toHaveCount(7, {
    timeout: 30000,
  });
  expect(wire.orders).toHaveLength(1);
});
test('lost batch reply recovers all cloids after reload without repeating the write', async ({
  page,
}) => {
  test.setTimeout(90000);
  const wire = await tradingNetwork(page);
  wire.loseOrderResponse = true;
  await connect(page);
  await review(page, 10);
  await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
  await expect.poll(() => wire.writes.filter((w) => w === 'order').length).toBe(1);
  await expect.poll(async () => (await records(page)).filter((r) => r.data.cloid).length).toBe(10);
  await page.reload();
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await expect
    .poll(
      async () =>
        (await records(page)).filter((r) => r.data.cloid && r.data.phase === 'open').length,
      { timeout: 45000 },
    )
    .toBe(10);
  expect(wire.writes.filter((w) => w === 'order')).toHaveLength(1);
});
test('mismatched response count never accepts children from that reply', async ({ page }) => {
  const wire = await tradingNetwork(page);
  wire.mismatchBatchResponse = true;
  wire.failRecovery = true;
  await connect(page);
  await review(page, 10);
  await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
  await expect(page.getByTestId('batch-result-row')).toHaveCount(10);
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '待核對' })).toHaveCount(10);
  expect(wire.writes.filter((w) => w === 'order')).toHaveLength(1);
});
test('storage failure after batch dispatch remains unknown instead of claiming it was not sent', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.exchangeDelayMs = 500;
  wire.failRecovery = true;
  await connect(page);
  await review(page, 2);
  await page.evaluate(() => {
    const state = window as unknown as { failBatchReads: boolean };
    state.failBatchReads = false;
    const original = IDBIndex.prototype.getAll;
    IDBIndex.prototype.getAll = function (...args) {
      if (state.failBatchReads && this.name === 'batch')
        throw new DOMException('Synthetic batch read failure', 'InvalidStateError');
      return original.apply(this, args);
    };
  });
  page.on('request', (request) => {
    if (request.url().endsWith('/exchange') && request.postDataJSON()?.action?.type === 'order')
      void page.evaluate(() => {
        (window as unknown as { failBatchReads: boolean }).failBatchReads = true;
      });
  });
  await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('訂單結果未知');
  await expect(page.getByRole('alert')).not.toContainText('尚未送出');
  expect(wire.writes.filter((w) => w === 'order')).toHaveLength(1);
  expect(
    (await records(page)).filter((r) => r.data.cloid && r.data.phase === 'unknown'),
  ).toHaveLength(2);
});
test('insufficient aggregate funds stop the whole cohort before any write', async ({ page }) => {
  const wire = await tradingNetwork(page);
  wire.funds = '50';
  await connect(page);
  await page.getByRole('button', { name: '批量下單', exact: true }).click();
  await page.getByText('貼上多筆訂單', { exact: true }).click();
  await page
    .getByLabel('Batch paste', { exact: true })
    .fill(Array.from({ length: 10 }, () => 'buy,58000,0.0002').join('\n'));
  await page.getByRole('button', { name: '套用訂單', exact: true }).click();
  await page.getByRole('button', { name: '預覽整批', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('可用資金');
  expect(wire.writes).toEqual(['approveAgent']);
});

test('a throttled batch leaves batch cancellation available; removing its queue group sends nothing', async ({
  page,
}) => {
  test.setTimeout(90000);
  const wire = await tradingNetwork(page);
  await connect(page);
  await review(page, 2);
  await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
  await expect(page.getByTestId('batch-result-row').filter({ hasText: '掛單中' })).toHaveCount(2);
  await page.getByRole('button', { name: '關閉批量視窗', exact: true }).click();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('stockperp-testnet-limits-v1');
      r.onsuccess = () => resolve(r.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction('limits', 'readwrite'),
        store = tx.objectStore('limits'),
        r = store.openCursor();
      r.onsuccess = () => {
        const cursor = r.result;
        if (!cursor) return;
        if (String(cursor.key).startsWith('backoff:') && String(cursor.key).endsWith(':order'))
          cursor.update({ ...cursor.value, blockedUntil: Date.now() + 60_000 });
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
    });
    db.close();
  });
  await review(page, 10);
  await page.getByRole('button', { name: '確認送出整批', exact: true }).click();
  await expect(page.getByTestId('batch-dialog')).toContainText('等待請求額度');
  await page.getByRole('button', { name: '關閉批量視窗', exact: true }).click();
  await page.getByRole('button', { name: '選取本頁（最多 100 筆）', exact: true }).click();
  await page.getByRole('button', { name: '撤銷已選 (2)', exact: true }).click();
  await page.getByRole('button', { name: '確認撤銷已選 (2)', exact: true }).click();
  await expect(page.getByTestId('batch-result-row')).toHaveCount(2);
  await expect.poll(() => wire.orders.length).toBe(0);
  await page.getByRole('button', { name: '關閉批量視窗', exact: true }).click();
  await page.getByRole('button', { name: /^批次結果 · 10/ }).click();
  await page.getByRole('button', { name: '移出整批佇列', exact: true }).click();
  await expect(page.getByTestId('batch-dialog')).toContainText('已移出佇列，未送出');
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
});
