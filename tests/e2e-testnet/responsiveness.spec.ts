import { expectPublicStorageOnly } from '../helpers/browser-storage';
import { expireSyntheticReadWindow } from '../helpers/rate-window';
import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';
import { selectMarket } from '../helpers/market-selector';

async function setup(page: Page) {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  return wire;
}
async function review(page: Page) {
  await page.getByLabel('Limit price', { exact: true }).fill('59000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
}
for (const width of [1440, 390, 320])
  test(`immediate truthful feedback and next-draft interaction ${width}px`, async ({
    page,
  }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 950 });
    const wire = await setup(page);
    if (width < 500) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    wire.infoDelayMs = 200;
    wire.exchangeDelayMs = 800;
    for (let n = 0; n < 5; n++) {
      await expireSyntheticReadWindow(page);
      await review(page);
      await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByTestId('execution-order').last()).toHaveAttribute(
        'data-phase',
        /checking|sending/,
      );
      await page.getByLabel('Limit price', { exact: true }).fill('58888');
      await page.getByLabel('Size', { exact: true }).fill('0.0003');
      await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
      await expect(page.getByLabel('Limit price', { exact: true })).toHaveValue('58888');
      await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
      await expect(page.getByTestId('operation-feedback')).toContainText('撤單中');
      if (n === 0)
        await page.screenshot({
          path: `${process.env.STOCKPERP_QA_IMAGES ?? 'output/playwright/responsiveness-v1'}/pending-${width}.png`,
          fullPage: true,
        });
      await expect(page.getByTestId('operation-feedback')).toHaveAttribute(
        'data-phase',
        'canceled',
      );
      expect(wire.writes.filter((w) => w === 'order')).toHaveLength(n + 1);
      expect(wire.writes.filter((w) => w === 'cancel')).toHaveLength(n + 1);
    }
    const timing = await page.evaluate(() =>
      Object.fromEntries(
        ['review.visible', 'submit.feedback', 'cancel.feedback', 'receipt.visible'].map((name) => [
          name,
          performance.getEntriesByName('stockperp.' + name).map((e) => e.duration),
        ]),
      ),
    );
    const p95 = (values: number[]) =>
      [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!;
    for (const key of ['review.visible', 'submit.feedback', 'cancel.feedback']) {
      expect(timing[key]!.length).toBeGreaterThanOrEqual(5);
      expect(p95(timing[key]!), key).toBeLessThanOrEqual(width < 500 ? 200 : 100);
    }
    expect(p95(timing['receipt.visible']!)).toBeLessThanOrEqual(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(wire.forbidden).toEqual([]);
    const dir = process.env.STOCKPERP_QA_DIR ?? 'docs/qa/responsiveness-v1';
    await mkdir(dir, { recursive: true });
    await writeFile(
      `${dir}/feedback-${width}.json`,
      JSON.stringify({ width, cpuRate: width < 500 ? 4 : 1, timing }, null, 2),
    );
    await info.attach('feedback-timings', {
      body: JSON.stringify(timing),
      contentType: 'application/json',
    });
  });

test('preview paints first, can be canceled; a failed send preserves the newer draft', async ({
  page,
}) => {
  const wire = await setup(page);
  wire.infoDelayMs = 800;
  await page.getByLabel('Limit price', { exact: true }).fill('59000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('preview-loading')).toBeVisible();
  await expect(
    page.getByRole('button', { name: '確認送出測試網訂單', exact: true }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '核對並預覽', exact: true })).toBeFocused();
  wire.infoDelayMs = 0;
  wire.exchangeDelayMs = 1200;
  wire.rejectOrder = true;
  await review(page);
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await selectMarket(page, 'xyz:NVDA');
  await page.getByLabel('Limit price', { exact: true }).fill('197');
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'rejected');
  await expect(page.getByLabel('Limit price', { exact: true })).toHaveValue('197');
  await expect(page.getByTestId('execution-order')).toHaveCount(0);
  await page.getByRole('button', { name: '恢復這筆草稿', exact: true }).click();
  await expect(page.getByLabel('Limit price', { exact: true })).toHaveValue('59000');
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});

test('unknown receipt stays confirming, duplicate click sends once, slow funds do not delay cancel', async ({
  page,
}) => {
  const wire = await setup(page);
  await review(page);
  const confirm = page.getByRole('button', { name: '確認送出測試網訂單', exact: true });
  await confirm.evaluate((el) => {
    (el as HTMLButtonElement).click();
    (el as HTMLButtonElement).click();
  });
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
  wire.delays.clearinghouseState = 10_000;
  wire.delays.userFills = 10_000;
  wire.exchangeDelayMs = 700;
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'canceled', {
    timeout: 2500,
  });
  await page.getByLabel('Size', { exact: true }).fill('0.0003');
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
  wire.delays = {};
  wire.loseOrderResponse = true;
  wire.unknownOrder = true;
  await review(page);
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'confirming');
  await expect(page.getByTestId('operation-feedback')).not.toContainText('已成交');
  expect(wire.writes.filter((w) => w === 'order')).toHaveLength(2);
});

test('sound preference persists without wallet state, blocked audio and reduced motion do not affect execution', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'AudioContext', {
      value: class {
        constructor() {
          throw new Error('audio blocked');
        }
      },
    });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const wire = await setup(page);
  await page.getByRole('button', { name: '交易提示音', exact: true }).click();
  await expect(page.getByRole('button', { name: '交易提示音', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await page.reload();
  await expect(page.getByRole('button', { name: '交易提示音', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expectPublicStorageOnly(page, ['stockperp.ui.sound']);
  await page.getByRole('button', { name: '交易提示音', exact: true }).click();
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await review(page);
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
  expect(wire.forbidden).toEqual([]);
});

test('fill wins cancellation race; early duplicate push and HTTP acknowledgment create one row', async ({
  page,
}) => {
  const wire = await setup(page);
  wire.pushBeforeReceipt = true;
  wire.receiptDelayMs = 800;
  await review(page);
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
  await expect(page.getByTestId('execution-order')).toHaveCount(1);
  wire.fillWinsCancel = true;
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'filled');
  await expect(page.getByTestId('journal-row')).toContainText('已成交 0.0002 / 0.0002');
  await expect(page.getByTestId('recorded-fees')).toContainText('0.001 USDC');
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
});

test('switching wallet during preflight discards feedback and never signs or dispatches the order', async ({
  page,
}) => {
  const wire = await setup(page);
  await review(page);
  wire.infoDelayMs = 1000;
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'checking');
  await page.evaluate(() =>
    (
      window as unknown as { syntheticWallet: { emit(n: string, v: unknown): void } }
    ).syntheticWallet.emit('accountsChanged', ['0x' + '2'.repeat(40)]),
  );
  await expect(page.getByTestId('operation-feedback')).toHaveCount(0);
  await expect(page.getByTestId('execution-order')).toHaveCount(0);
  await expect(page.getByTestId('trade-session')).toContainText('尚無可用');
  expect(wire.writes).toEqual(['approveAgent']);
});
