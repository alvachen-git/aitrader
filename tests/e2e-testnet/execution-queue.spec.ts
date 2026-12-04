import { expireSyntheticReadWindow } from '../helpers/rate-window';
import { mkdir, writeFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension, syntheticAddress } from '../helpers/signing';

async function connect(page: Page) {
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
}
async function order(page: Page, price = '59000') {
  await page.getByLabel('Limit price', { exact: true }).fill(price);
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
}
async function work(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('stockperp-testnet-execution-v1');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const rows = await new Promise<
      { state: string; kind: string; amount: string; intentId: string | null }[]
    >((resolve) => {
      const r = db.transaction('work').objectStore('work').getAll();
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    return rows;
  });
}
test('normal backoff stays interactive, cancellation bypasses it, removed work never sends, and local archive is visible', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await connect(page);
  await order(page);
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
  await page.evaluate(async (account) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('stockperp-testnet-limits-v1');
      r.onsuccess = () => resolve(r.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction('limits', 'readwrite'),
        store = tx.objectStore('limits'),
        r = store.get('action:' + account);
      r.onsuccess = () =>
        store.put(
          { ...r.result, buckets: [], blockedUntil: Date.now() + 60_000 },
          'backoff:' + account + ':order',
        );
      tx.oncomplete = () => resolve();
    });
    db.close();
  }, syntheticAddress);
  await order(page, '58900');
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'throttled');
  await expect(page.getByTestId('queue-item')).toContainText('等待請求額度');
  await page.getByLabel('Limit price', { exact: true }).fill('58800');
  await page
    .getByTestId('execution-order')
    .filter({ hasText: '59000' })
    .getByRole('button', { name: '撤銷此單', exact: true })
    .click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'canceled');
  await page
    .getByTestId('queue-item')
    .filter({ hasText: '58900' })
    .getByRole('button', { name: '移除待處理操作' })
    .click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'withdrawn');
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
  await page.getByRole('tab', { name: '歷史訂單', exact: true }).click();
  await page.getByText('本站完整記錄', { exact: true }).click();
  await expect(page.getByTestId('archive-row')).toHaveCount(2);
  await expect(page.getByTestId('archive-row').filter({ hasText: '撤單' })).toContainText('已撤銷');
  await page.screenshot({
    path: 'output/playwright/indexed-execution-v1/archive-desktop.png',
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await page.screenshot({
    path: 'output/playwright/indexed-execution-v1/archive-mobile.png',
    fullPage: true,
  });
});
test('two pending receipts do not block another preview, queue removal or the reserved cancel lane', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await connect(page);
  await order(page);
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
  let release!: () => void;
  wire.orderReceiptGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    wire.pushBeforeReceipt = true;
    await order(page, '58900');
    await order(page, '58800');
    await expect.poll(() => wire.writes.filter((w) => w === 'order').length).toBe(3);
    await order(page, '58700');
    await expect(page.getByTestId('queue-item').filter({ hasText: '排隊中' })).toHaveCount(1);
    expect(wire.writes.filter((w) => w === 'order')).toHaveLength(3);
    const held = (await work(page)).filter((w) => w.state !== 'released' && w.kind === 'order');
    expect(held).toHaveLength(3);
    await page.getByTestId('queue-item').filter({ hasText: '排隊中' }).getByRole('button').click();
    await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'withdrawn');
    await expect
      .poll(
        async () =>
          (await work(page)).filter((w) => w.state !== 'released' && w.kind === 'order').length,
      )
      .toBe(2);
    const started = Date.now();
    await page
      .getByTestId('execution-order')
      .filter({ hasText: '59000' })
      .getByRole('button', { name: '撤銷此單', exact: true })
      .click();
    await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'canceled', {
      timeout: 2500,
    });
    const cancelVisibleMs = Date.now() - started;
    expect(cancelVisibleMs).toBeLessThan(2500);
    expect(wire.writes).toEqual(['approveAgent', 'order', 'order', 'order', 'cancel']);
    await expect(page.getByTestId('execution-order').filter({ hasText: '58900' })).toHaveCount(1);
    await expect(page.getByTestId('execution-order').filter({ hasText: '58800' })).toHaveCount(1);
    await expect(page.getByTestId('execution-order').filter({ hasText: '58900' })).toContainText(
      '掛單中',
    );
    await page.screenshot({
      path: 'output/playwright/execution-queue-v1/queue-desktop.png',
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 900 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({
      path: 'output/playwright/execution-queue-v1/queue-mobile.png',
      fullPage: true,
    });
    const timings = await page.evaluate(() =>
      performance
        .getEntriesByType('measure')
        .filter((e) => /^stockperp\.(submit|cancel)\./.test(e.name))
        .map((e) => ({ name: e.name, ms: e.duration })),
    );
    await mkdir('docs/qa/execution-queue-v1', { recursive: true });
    await writeFile(
      'docs/qa/execution-queue-v1/concurrency-probe.json',
      JSON.stringify(
        {
          synthetic: true,
          capturedAt: new Date().toISOString(),
          scenario:
            'Two HTTP order receipts held while a later queued order is removed and a cancellation completes',
          cancelVisibleMs,
          orderWrites: 3,
          cancelWrites: 1,
          timings,
        },
        null,
        2,
      ) + '\n',
    );
  } finally {
    release();
  }
  await expect
    .poll(async () => (await work(page)).filter((w) => w.state === 'sending').length)
    .toBe(0);
  expect(new Set(wire.nonces).size).toBe(wire.nonces.length);
  expect(wire.forbidden).toEqual([]);
});

test('unknown receipt retains budget, permits only remaining funds and never replays on reload', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.funds = '30';
  await connect(page);
  wire.unknownOrder = true;
  await order(page);
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'confirming');
  await order(page, '58900');
  await expect.poll(() => wire.writes.filter((w) => w === 'order').length).toBe(2);
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'confirming');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-error')).toContainText('預留');
  await expect
    .poll(async () => (await work(page)).filter((w) => w.state === 'unknown').length)
    .toBe(2);
  await expireSyntheticReadWindow(page);
  await page.reload();
  expect(wire.writes.filter((w) => w === 'order')).toHaveLength(2);
  expect((await work(page)).filter((w) => w.state === 'unknown')).toHaveLength(2);
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  await page.getByLabel('Limit price', { exact: true }).fill('59000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-error')).toContainText('預留');
  expect(wire.writes.filter((w) => w === 'order')).toHaveLength(2);
});

test('disconnect aborts an unsent queued order while sent outcomes retain their reservations', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await connect(page);
  let release!: () => void;
  wire.orderReceiptGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await order(page);
    await order(page, '58900');
    await expect.poll(() => wire.writes.filter((w) => w === 'order').length).toBe(2);
    await order(page, '58800');
    await expect(page.getByTestId('queue-item').filter({ hasText: '排隊中' })).toHaveCount(1);
    await page.evaluate(() =>
      (
        window as unknown as { syntheticWallet: { emit(n: string, v: unknown): void } }
      ).syntheticWallet.emit('accountsChanged', ['0x' + '2'.repeat(40)]),
    );
    await expect(page.getByTestId('queue-item')).toHaveCount(0);
    await expect
      .poll(async () => (await work(page)).filter((w) => w.state === 'queued').length)
      .toBe(0);
    const outstanding = (await work(page)).filter((w) => w.state !== 'released');
    expect(outstanding).toHaveLength(2);
    expect(outstanding.every((w) => w.intentId && Number(w.amount) > 0)).toBe(true);
  } finally {
    release();
  }
  expect(wire.writes.filter((w) => w === 'order')).toHaveLength(2);
});

test('removing a checking order stops immediately even when the wallet extension never answers', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await connect(page);
  await page.getByLabel('Limit price', { exact: true }).fill('59000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as {
      binancew3w: { ethereum: { request(input: { method: string }): Promise<unknown> } };
    };
    const provider = host.binancew3w.ethereum;
    const original = provider.request.bind(provider);
    provider.request = (input) =>
      ['eth_accounts', 'eth_chainId'].includes(input.method)
        ? new Promise(() => {})
        : original(input);
  });
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('queue-item')).toHaveAttribute('data-phase', 'checking');
  await page.getByTestId('queue-item').getByRole('button', { name: '移除待處理操作' }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'withdrawn', {
    timeout: 1000,
  });
  await expect
    .poll(async () => (await work(page)).filter((w) => w.state !== 'released').length)
    .toBe(0);
  expect(wire.writes).toEqual(['approveAgent']);
});
