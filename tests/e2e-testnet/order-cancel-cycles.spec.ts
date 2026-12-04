import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';

test('one account can repeatedly place and cancel after idle without exhausting read budget', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const wire = await tradingNetwork(page);
  wire.infoDelayMs = 250;
  wire.exchangeDelayMs = 250;
  wire.pushBeforeReceipt = true;
  wire.mode = 'unifiedAccount';
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  const samples: unknown[] = [];
  const counts = () =>
    wire.reads.reduce(
      (all, type) => {
        all[type] = (all[type] ?? 0) + 1;
        return all;
      },
      {} as Record<string, number>,
    );
  try {
    await page.waitForTimeout(32_000);
    samples.push({ stage: 'idle', reads: counts() });
    for (let i = 0; i < 6; i++) {
      await page.getByLabel('Limit price', { exact: true }).fill('58000');
      await page.getByLabel('Size', { exact: true }).fill('0.0002');
      let start = Date.now();
      await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
      await expect(page.getByTestId('trade-preview')).toBeVisible({ timeout: 4000 });
      const previewMs = Date.now() - start;
      start = Date.now();
      await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
      const row = page.getByTestId('execution-order').filter({ hasText: '掛單中' });
      await expect(row).toHaveCount(1, { timeout: 4000 });
      const submitMs = Date.now() - start;
      start = Date.now();
      await row.getByRole('button', { name: '撤銷此單', exact: true }).click();
      await expect(page.getByTestId('operation-feedback')).toHaveAttribute(
        'data-phase',
        'canceled',
        { timeout: 4000 },
      );
      samples.push({
        cycle: i + 1,
        previewMs,
        submitMs,
        cancelMs: Date.now() - start,
        reads: counts(),
      });
      await page.waitForTimeout(6500);
    }
    expect(wire.writes.filter((w) => w === 'order')).toHaveLength(6);
    expect(wire.writes.filter((w) => w === 'cancel')).toHaveLength(6);
    expect(wire.orders).toEqual([]);
    expect(new Set(wire.nonces).size).toBe(wire.nonces.length);
    expect(wire.forbidden).toEqual([]);
    // Push feedback is immediate, but the persisted recovery ledger must also converge.
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const db = await new Promise<IDBDatabase>((resolve, reject) => {
              const r = indexedDB.open('stockperp-testnet-execution-v1');
              r.onsuccess = () => resolve(r.result);
              r.onerror = () => reject(r.error);
            });
            try {
              return await new Promise<number>((resolve, reject) => {
                const tx = db.transaction('records', 'readonly');
                const r = tx.objectStore('records').getAll();
                tx.oncomplete = () =>
                  resolve(
                    r.result.filter(
                      (row: { kind: string; active: number; data: { phase: string } }) =>
                        row.kind === 'intent' && row.active === 0 && row.data.phase === 'canceled',
                    ).length,
                  );
                tx.onabort = () => reject(tx.error);
              });
            } finally {
              db.close();
            }
          }),
        { timeout: 45_000, intervals: [500, 1000] },
      )
      .toBe(6);
    samples.push({ stage: 'archive-converged', canceled: 6 });
  } finally {
    const budget = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open('stockperp-testnet-limits-v1');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      try {
        return await new Promise<unknown>((resolve, reject) => {
          const tx = db.transaction('limits', 'readonly');
          const r = tx.objectStore('limits').get('ip');
          tx.oncomplete = () => resolve({ at: Date.now(), state: r.result });
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    });
    await mkdir('docs/qa/order-cancel-cycles', { recursive: true });
    await writeFile(
      'docs/qa/order-cancel-cycles/latest.json',
      JSON.stringify(
        {
          synthetic: true,
          clockAccelerated: false,
          budgetReset: false,
          samples,
          reads: counts(),
          writes: wire.writes,
          budget,
        },
        null,
        2,
      ) + '\n',
    );
  }
});
