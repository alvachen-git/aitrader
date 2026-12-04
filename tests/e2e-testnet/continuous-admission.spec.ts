import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';

// Real rolling budget and clock: never clear/age the limiter between orders.
for (const width of [1440, 390])
  test(`three paced orders and a cancellation stay usable with real read budgets ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    const wire = await tradingNetwork(page);
    wire.infoDelayMs = 250;
    wire.exchangeDelayMs = 250;
    wire.pushBeforeReceipt = true;
    await mockSigningExtension(page);
    await page.goto('/trade');
    await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
    await page.getByTestId('wallet-option-binance-injected').click();
    await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
    await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
    const samples: unknown[] = [];
    const checkpoint = async (stage: string) => {
      const budget = await page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve) => {
          const r = indexedDB.open('stockperp-testnet-limits-v1');
          r.onsuccess = () => resolve(r.result);
        });
        const state = await new Promise<{
          buckets: { at: number; weight: number; priority?: string }[];
        }>((resolve) => {
          const r = db.transaction('limits').objectStore('limits').get('ip');
          r.onsuccess = () => resolve(r.result);
        });
        db.close();
        return state.buckets
          .filter((b) => b.at > Date.now() - 60_000)
          .reduce(
            (totals, b) => {
              const key = b.priority ?? 'legacy';
              totals[key] = (totals[key] ?? 0) + b.weight;
              return totals;
            },
            {} as Record<string, number>,
          );
      });
      samples.push({
        stage,
        budget,
        reads: wire.reads.reduce(
          (a, t) => {
            a[t] = (a[t] ?? 0) + 1;
            return a;
          },
          {} as Record<string, number>,
        ),
      });
    };
    try {
      const prices = width === 390 ? ['58000', '58000', '58000'] : ['58000', '57900', '57800'];
      for (const [i, price] of prices.entries()) {
        // Human typing/review cadence, long enough for the post-receipt background refresh.
        await page.waitForTimeout(3500);
        await page.getByLabel('Limit price', { exact: true }).fill(price);
        await page.getByLabel('Size', { exact: true }).fill('0.0002');
        await checkpoint(price + ':before');
        const reviewedAt = Date.now();
        await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
        await expect(page.getByTestId('trade-preview')).toBeVisible({ timeout: 4000 });
        const reviewMs = Date.now() - reviewedAt;
        await checkpoint(price + ':review');
        const submittedAt = Date.now();
        await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
        await expect(page.getByTestId('execution-order').filter({ hasText: price })).toHaveCount(
          width === 390 ? i + 1 : 1,
          { timeout: 4000 },
        );
        await expect(
          page.getByTestId('execution-order').filter({ hasText: price }).last(),
        ).toContainText('掛單中', { timeout: 4000 });
        samples.push({ price, reviewMs, orderReportedMs: Date.now() - submittedAt });
      }
      const canceledAt = Date.now();
      await page
        .getByTestId('execution-order')
        .filter({ hasText: '58000' })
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
      samples.push({ cancelReportedMs: Date.now() - canceledAt });
      expect(new Set(wire.nonces).size).toBe(wire.nonces.length);
      expect(wire.writes).toEqual(['approveAgent', 'order', 'order', 'order', 'cancel']);
      expect(wire.forbidden).toEqual([]);
    } finally {
      await checkpoint('end');
      await mkdir('docs/qa/continuous-admission-fix', { recursive: true });
      await writeFile(
        `docs/qa/continuous-admission-fix/requests-${width}.json`,
        JSON.stringify(
          {
            synthetic: true,
            width,
            delayPerRequestMs: 250,
            gapBetweenOrdersMs: 3500,
            budgetReset: false,
            samples,
          },
          null,
          2,
        ) + '\n',
      );
    }
  });

test('a genuine capacity wait is visible immediately, remains cancelable, and never submits an order', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  // Explicit fault injection, separate from the unmodified-budget continuous flow above.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('stockperp-testnet-limits-v1');
      r.onsuccess = () => resolve(r.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction('limits', 'readwrite'),
        store = tx.objectStore('limits'),
        r = store.get('ip');
      r.onsuccess = () => store.put({ ...r.result, blockedUntil: Date.now() + 12_000 }, 'ip');
      tx.oncomplete = () => resolve();
    });
    db.close();
  });
  await page.getByLabel('Limit price', { exact: true }).fill('58000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('preview-loading')).toContainText('請求較多', {
    timeout: 1000,
  });
  await expect(
    page.getByRole('button', { name: '確認送出測試網訂單', exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: '重新核對', exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole('button', { name: '重新核對', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '返回修改', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel('Limit price', { exact: true }).fill('57900');
  expect(wire.writes).toEqual(['approveAgent']);
  expect(wire.forbidden).toEqual([]);
});
