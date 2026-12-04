import { expectPublicStorageOnly } from '../helpers/browser-storage';
import { expireSyntheticReadWindow } from '../helpers/rate-window';
import { selectMarket } from '../helpers/market-selector';
import { expect, test, type Page } from '@playwright/test';
import { mockSigningExtension } from '../helpers/signing';
import { tradingNetwork } from '../helpers/trading';
async function connect(page: Page) {
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await expect(page.getByRole('button', { name: '更新帳戶 / 查詢恢復' })).toBeEnabled({
    timeout: 15000,
  });
}
async function authorize(page: Page) {
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
}
async function preview(page: Page, price = '59000', size = '0.0002') {
  await page.getByLabel('Limit price', { exact: true }).fill(price);
  await page.getByLabel('Size', { exact: true }).fill(size);
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
}
async function submit(page: Page) {
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeEnabled();
  // The ticket is now usable before the receipt. Wait for the operation outcome separately.
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute(
    'data-phase',
    /^(open|partially_filled|filled|canceled|rejected|failed|confirming)$/,
  );
}
for (const width of [1440, 390])
  test(`signed session, order, cancel, filled reduction and persistence ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 950 });
    const wire = await tradingNetwork(page);
    await mockSigningExtension(page);
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await connect(page);
    await authorize(page);
    await preview(page);
    await submit(page);
    await expect(page.getByTestId('journal-row')).toContainText('掛單中');
    wire.failBook = true;
    await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
    await expect(page.getByTestId('journal-row')).toContainText('已取消');
    wire.failBook = false;
    await expireSyntheticReadWindow(page);
    await preview(page, '60001');
    await submit(page);
    await expect(page.getByTestId('trade-position')).toContainText('0.0002');
    await page.getByRole('tab', { name: '目前持倉', exact: true }).click();
    await page.getByRole('button', { name: '填入減倉草稿' }).click();
    await expireSyntheticReadWindow(page);
    await preview(page, '60000');
    await submit(page);
    expect(wire.position).toBe(0);
    await expect
      .poll(() =>
        page.evaluate(() => performance.getEntriesByName('stockperp.receipt.visible').length),
      )
      .toBeGreaterThan(0);
    const timings = await page.evaluate(() =>
      Object.fromEntries(
        ['review.visible', 'submit.receipt', 'receipt.visible'].map((name) => [
          name,
          performance.getEntriesByName('stockperp.' + name).map((e) => e.duration),
        ]),
      ),
    );
    for (const durations of Object.values(timings)) {
      expect(durations.length).toBeGreaterThan(0);
      expect(durations.every((ms) => Number.isFinite(ms) && ms >= 0)).toBe(true);
    }
    await testInfo.attach('synthetic-stage-timings.json', {
      body: JSON.stringify(timings),
      contentType: 'application/json',
    });
    expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel', 'order', 'order']);
    expect(new Set(wire.nonces).size).toBe(wire.nonces.length);
    await page.screenshot({
      path: `output/playwright/${process.env.STOCKPERP_QA_LABEL ?? 's2-05-06'}-trade-${width}.png`,
      fullPage: true,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expectPublicStorageOnly(page);
    await expireSyntheticReadWindow(page);
    await page.reload();
    await expect(page.getByTestId('trade-session')).toContainText('尚無可用');
    await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
    await page.getByTestId('wallet-option-binance-injected').click();
    await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
    await expect(page.getByTestId('journal-row')).toHaveCount(3);
    expect(wire.writes).toHaveLength(5);
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Testnet trading', exact: true })).toBeVisible();
    expect(wire.forbidden).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
test('lost response recovers across refresh without resending or retaining the session key', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.loseOrderResponse = true;
  await mockSigningExtension(page);
  await connect(page);
  await authorize(page);
  await preview(page);
  await submit(page);
  await expect(page.getByTestId('trade-error')).toContainText('訂單結果未知');
  await connect(page);
  await expect(page.getByTestId('journal-row')).toContainText('掛單中');
  expect(wire.writes).toEqual(['approveAgent', 'order']);
  await expect(page.getByTestId('trade-session')).toContainText('尚無可用');
});
test('legacy unknownOid without a reservation still blocks new orders after reauthorization', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  wire.unknownOrder = true;
  await mockSigningExtension(page);
  await connect(page);
  await authorize(page);
  await preview(page);
  await submit(page);
  await expect(page.getByTestId('trade-error')).toContainText('訂單結果未知');
  // Simulate a pre-queue journal: it has an unknown intent but no corresponding risk reservation.
  // A funded unknown created by the new queue is covered separately in execution-queue.spec.ts.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('stockperp-testnet-execution-v1');
      r.onsuccess = () => resolve(r.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction('work', 'readwrite');
      tx.objectStore('work').clear();
      tx.oncomplete = () => resolve();
    });
    db.close();
  });
  await expireSyntheticReadWindow(page);
  await connect(page);
  await expect(page.getByTestId('journal-row')).toContainText('結果未知');
  await authorize(page);
  await preview(page);
  await submit(page);
  await expect(page.getByTestId('trade-error')).toContainText('有未確認訂單');
  expect(wire.writes.filter((x) => x === 'order')).toHaveLength(1);
});
test('partial fills survive recovery, duplicate fill replay and cancellation', async ({ page }) => {
  const wire = await tradingNetwork(page);
  wire.partial = true;
  await mockSigningExtension(page);
  await connect(page);
  await authorize(page);
  await preview(page);
  await submit(page);
  await page.getByRole('button', { name: '更新帳戶 / 查詢恢復' }).click();
  await expect(page.getByTestId('journal-row')).toContainText('部分成交');
  await expect(page.getByTestId('journal-row')).toContainText('0.0001 / 0.0002');
  await expect(page.locator('.sp-order-badge')).toHaveText('部分成交');
  wire.fills.push(...wire.fills);
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await expect(page.getByTestId('journal-row')).toContainText('已取消');
  await expect(page.getByTestId('journal-row')).toContainText('0.0001 / 0.0002');
});
test('wallet refusal and inadequate funds do not submit orders', async ({ page }) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page, 'reject');
  await connect(page);
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-error')).toContainText('已取消錢包簽名');
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  expect(wire.writes).toEqual([]);
  wire.funds = '0';
  await page.getByLabel('Limit price', { exact: true }).fill('59000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-error')).toContainText('測試網可用資金不足');
  await expect(page.getByTestId('trade-preview')).toHaveCount(0);
});
test('stock price deviation, excessive size, stale preview, mainnet CSP and no automatic trade', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await authorize(page);
  await selectMarket(page, 'xyz:NVDA');
  await page.getByLabel('Limit price', { exact: true }).fill('100');
  await page.getByLabel('Size', { exact: true }).fill('1');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-error')).toContainText('限價與標記價相差超過 20%');
  await selectMarket(page, 'BTC');
  await page.getByLabel('Limit price', { exact: true }).fill('60000');
  await page.getByLabel('Size', { exact: true }).fill('1');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-error')).toContainText('每單測試名義額上限');
  await expireSyntheticReadWindow(page);
  await preview(page);
  await page.clock.install();
  await page.clock.fastForward(16000);
  await expect(
    page.getByRole('button', { name: '確認送出測試網訂單', exact: true }),
  ).toBeDisabled();
  const blocked = await page.evaluate(async () => {
    try {
      await fetch('https://api.hyperliquid.xyz/exchange', { method: 'POST', body: '{}' });
      return false;
    } catch {
      return true;
    }
  });
  expect(blocked).toBe(true);
  expect(wire.writes).toEqual(['approveAgent']);
  expect(wire.forbidden).toEqual([]);
});

test('Binance App encrypted relay approves session on chain 1 and places a test order', async ({
  page,
}) => {
  const { mockSigningRelay } = await import('../helpers/binance-signing-relay');
  const relay = await mockSigningRelay(page);
  const wire = await tradingNetwork(page, '0x1');
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-qr').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await expect(page.getByRole('button', { name: '更新帳戶 / 查詢恢復' })).toBeEnabled({
    timeout: 15000,
  });
  await authorize(page);
  await preview(page);
  await submit(page);
  await expect(page.getByTestId('journal-row')).toContainText('掛單中');
  expect(relay.methods.filter((m) => m === 'eth_signTypedData_v4')).toHaveLength(1);
  expect(wire.writes).toEqual(['approveAgent', 'order']);
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByRole('button', { name: '斷開連接', exact: true }).click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('尚無可用');
});
test('storage failure blocks sending; changed wallet invalidates ready session', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await authorize(page);
  await preview(page);
  await page.evaluate(() =>
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }),
  );
  await submit(page);
  expect(wire.writes).toEqual(['approveAgent']);
  await expect(page.getByTestId('trade-error')).toContainText('STORAGE_UNAVAILABLE');
  await page.evaluate(() =>
    (
      window as unknown as { syntheticWallet: { emit(n: string, v: unknown): void } }
    ).syntheticWallet.emit('accountsChanged', ['0x' + '2'.repeat(40)]),
  );
  await expect(page.getByTestId('trade-session')).toContainText('尚無可用');
  await expect(page.getByTestId('trade-preview')).toHaveCount(0);
  expect(wire.writes).toHaveLength(1);
});
test('a slow account recovery lock does not block reserved order execution', async ({ page }) => {
  const { syntheticAddress } = await import('../helpers/signing');
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await authorize(page);
  await preview(page);
  await page.evaluate(async (account) => {
    await new Promise<void>((resolve) => {
      void navigator.locks.request('stockperp-testnet-trade:' + account, async () => {
        resolve();
        await new Promise(() => {});
      });
    });
  }, syntheticAddress);
  await submit(page);
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});

for (const coin of ['BTC', 'xyz:TSLA'])
  test(`one-sided ${coin} book explains the applicable restriction without sending`, async ({
    page,
  }) => {
    const wire = await tradingNetwork(page);
    wire.oneSidedBook = true;
    await mockSigningExtension(page);
    await connect(page);
    await selectMarket(page, coin);
    await page.getByLabel('Limit price', { exact: true }).fill(coin === 'BTC' ? '55000' : '140');
    await page.getByLabel('Size', { exact: true }).fill(coin === 'BTC' ? '0.0005' : '1');
    await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
    await expect(page.getByTestId('trade-error')).toContainText('目前只有單邊報價');
    await expect(page.getByTestId('trade-error')).not.toContainText('BOOK_ONE_SIDED');
    await expect(page.getByTestId('trade-preview')).toHaveCount(0);
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(page.getByTestId('trade-error')).toContainText('Only one side');
    expect(wire.writes).toEqual([]);
  });
