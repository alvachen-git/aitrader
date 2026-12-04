import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';

async function authorize(page: Page) {
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
}

for (const scenario of [
  { name: 'five-orders', count: 5, reconnect: false },
  { name: 'five-orders-after-reconnect', count: 5, reconnect: true },
])
  test(`continuous ${scenario.name} retains real budgets and existing order history`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const wire = await tradingNetwork(page);
    wire.infoDelayMs = 250;
    wire.exchangeDelayMs = 250;
    wire.pushBeforeReceipt = true;
    await mockSigningExtension(page);
    await page.goto('/trade');
    await authorize(page);
    const samples: { index: number; previewMs: number; submittedMs: number }[] = [];
    try {
      for (let i = 0; i < scenario.count; i++) {
        if (scenario.reconnect && i === 2) {
          // Same origin, same real IndexedDB: retain HTTP budget, signers, open orders and reservations.
          await page.reload();
          await authorize(page);
        }
        await page.waitForTimeout(3500);
        await page.getByLabel('Limit price', { exact: true }).fill('58000');
        await page.getByLabel('Size', { exact: true }).fill('0.0002');
        const previewAt = Date.now();
        await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
        await expect(page.getByTestId('trade-preview')).toBeVisible({ timeout: 4000 });
        const previewMs = Date.now() - previewAt;
        const submitAt = Date.now();
        await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
        await expect(page.getByTestId('execution-order').filter({ hasText: '掛單中' })).toHaveCount(
          i + 1,
          { timeout: 4000 },
        );
        samples.push({ index: i + 1, previewMs, submittedMs: Date.now() - submitAt });
      }
      await page
        .getByTestId('execution-order')
        .first()
        .getByRole('button', { name: '撤銷此單', exact: true })
        .click();
      await expect(page.getByTestId('operation-feedback')).toHaveAttribute(
        'data-phase',
        'canceled',
        {
          timeout: 4000,
        },
      );
      expect(wire.writes.filter((w) => w === 'order')).toHaveLength(scenario.count);
      expect(wire.writes.filter((w) => w === 'cancel')).toHaveLength(1);
      expect(wire.orders).toHaveLength(scenario.count - 1);
      expect(new Set(wire.nonces).size).toBe(wire.nonces.length);
      expect(wire.forbidden).toEqual([]);
    } finally {
      await mkdir('docs/qa/order-cancel-cycles', { recursive: true });
      await writeFile(
        `docs/qa/order-cancel-cycles/${scenario.name}.json`,
        JSON.stringify(
          {
            scenario,
            synthetic: true,
            budgetReset: false,
            clockAccelerated: false,
            delayMs: 250,
            samples,
            reads: wire.reads.reduce(
              (r, type) => {
                r[type] = (r[type] ?? 0) + 1;
                return r;
              },
              {} as Record<string, number>,
            ),
            writes: wire.writes,
          },
          null,
          2,
        ) + '\n',
      );
    }
  });

test('rapid reviews reuse facts but confirmation rereads changed funds before sending', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.goto('/trade');
  await authorize(page);
  await page.getByLabel('Limit price', { exact: true }).fill('58000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  const review = async () => {
    await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
    await expect(page.getByTestId('trade-preview')).toBeVisible();
  };
  await review();
  const reads = wire.reads.filter((t) => t === 'userFees').length;
  await page.getByRole('button', { name: '返回修改', exact: true }).click();
  await review();
  expect(wire.reads.filter((t) => t === 'userFees')).toHaveLength(reads);
  wire.funds = '0';
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'failed');
  expect(wire.reads.filter((t) => t === 'userFees')).toHaveLength(reads + 1);
  expect(wire.writes).toEqual(['approveAgent']);
});

test('a short quota wait clears when reads resume instead of leaving a zero-second countdown', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.goto('/trade');
  await authorize(page);
  wire.delays.userFees = 2000;
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('stockperp-testnet-limits-v1');
      r.onsuccess = () => resolve(r.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction('limits', 'readwrite'),
        store = tx.objectStore('limits'),
        r = store.get('ip');
      r.onsuccess = () => store.put({ ...r.result, blockedUntil: Date.now() + 1500 }, 'ip');
      tx.oncomplete = () => resolve();
    });
    db.close();
  });
  await page.getByLabel('Limit price', { exact: true }).fill('58000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('preview-loading')).toContainText('請求較多', { timeout: 1000 });
  await expect(page.getByTestId('preview-loading')).toContainText('正在核對價格與可用資金', {
    timeout: 3000,
  });
  await expect(page.getByTestId('preview-loading')).not.toContainText('約 0 秒');
  await expect(page.getByTestId('trade-preview')).toBeVisible({ timeout: 4000 });
  expect(wire.writes).toEqual(['approveAgent']);
});

test('two tabs share real limits while the hidden account stops duplicate polling', async ({
  page,
  context,
}) => {
  test.setTimeout(65_000);
  const other = await context.newPage();
  const otherWire = await tradingNetwork(other);
  otherWire.infoDelayMs = 250;
  await mockSigningExtension(other);
  await other.goto('/trade');
  await other.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await other.getByTestId('wallet-option-binance-injected').click();
  await other.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await expect(other.getByRole('button', { name: '更新帳戶 / 查詢恢復' })).toBeEnabled();
  // Headless pages do not follow OS tab visibility. Inject only visibility, never time/budget.
  await other.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await other.waitForTimeout(1000); // let already-admitted reads finish
  const hiddenAt = Date.now(),
    idleReads = otherWire.reads.length;
  const wire = await tradingNetwork(page);
  wire.infoDelayMs = 250;
  wire.exchangeDelayMs = 250;
  wire.pushBeforeReceipt = true;
  await mockSigningExtension(page);
  await page.goto('/trade');
  await authorize(page);
  const samples = [];
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(3500);
    await page.getByLabel('Limit price', { exact: true }).fill('58000');
    await page.getByLabel('Size', { exact: true }).fill('0.0002');
    const start = Date.now();
    await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
    await expect(page.getByTestId('trade-preview')).toBeVisible({ timeout: 4000 });
    const reviewMs = Date.now() - start,
      sent = Date.now();
    await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
    await expect(page.getByTestId('execution-order').filter({ hasText: '掛單中' })).toHaveCount(
      i + 1,
      { timeout: 4000 },
    );
    samples.push({ reviewMs, submittedMs: Date.now() - sent });
  }
  await page
    .getByTestId('execution-order')
    .first()
    .getByRole('button', { name: '撤銷此單', exact: true })
    .click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'canceled', {
    timeout: 4000,
  });
  await page.waitForTimeout(Math.max(0, 31_000 - (Date.now() - hiddenAt)));
  expect(otherWire.reads.length).toBe(idleReads);
  expect(otherWire.writes).toEqual([]);
  expect(wire.writes).toEqual(['approveAgent', 'order', 'order', 'order', 'cancel']);
  await other.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => otherWire.reads.length).toBeGreaterThan(idleReads);
  await mkdir('docs/qa/sustained-order-flow', { recursive: true });
  await writeFile(
    'docs/qa/sustained-order-flow/two-tabs.json',
    JSON.stringify(
      {
        synthetic: true,
        budgetReset: false,
        visibilityInjected: true,
        samples,
        hiddenRestRequests: 0,
        visibleResumed: true,
      },
      null,
      2,
    ),
  );
  await other.close();
});
