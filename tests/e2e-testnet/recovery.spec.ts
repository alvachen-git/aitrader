import { expect, test, type Page } from '@playwright/test';
async function enter(page: Page) {
  await page.goto('/recovery-lab');
  await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeVisible();
}
async function create(page: Page) {
  await page.getByRole('button', { name: '建立本地演練意圖' }).click();
  await expect(page.getByTestId('intent-card')).toHaveCount(1);
}
async function dispatch(page: Page) {
  await page.getByRole('button', { name: '模擬已發送但結果未知' }).click();
  await expect(page.getByTestId('intent-phase').first()).toHaveAttribute('data-phase', 'unknown');
}
async function recover(page: Page, value: string) {
  await page.getByLabel('恢復情境').selectOption(value);
  await page.getByRole('button', { name: '執行模擬恢復查詢' }).first().click();
}

test('real IndexedDB survives reload; unknownOid/failure never resends or clears; partial replay dedupes', async ({
  page,
}) => {
  const external: string[] = [],
    errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://**/*', async (route) => {
    external.push(route.request().url());
    await route.abort();
  });
  await enter(page);
  await create(page);
  const id = await page.getByTestId('intent-id').textContent(),
    nonce = await page.getByTestId('intent-nonce').textContent();
  await dispatch(page);
  await page.reload();
  await expect(page.getByTestId('intent-id')).toHaveText(id!);
  await expect(page.getByTestId('intent-nonce')).toHaveText(nonce!);
  await recover(page, 'absent');
  await expect(page.getByText('UNKNOWN_OID_NOT_PROOF', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeDisabled();
  await recover(page, 'failure');
  await expect(page.getByText('RECOVERY_QUERY_FAILED', { exact: true })).toBeVisible();
  await recover(page, 'partial');
  await expect(page.getByTestId('intent-phase')).toHaveAttribute('data-phase', 'partially_filled');
  await expect(page.getByTestId('filled-size')).toHaveText('0.25 / 1');
  await expect(page.getByTestId('fill-count')).toHaveText('1');
  await recover(page, 'partial');
  await expect(page.getByTestId('fill-count')).toHaveText('1');
  await recover(page, 'canceled');
  await expect(page.getByTestId('intent-phase')).toHaveAttribute('data-phase', 'canceled');
  await expect(page.getByTestId('filled-size')).toHaveText('0.25 / 1');
  await page.reload();
  await expect(page.getByTestId('intent-phase')).toHaveAttribute('data-phase', 'canceled');
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
  const databases = await page.evaluate(() => indexedDB.databases());
  expect(databases.map((d) => d.name)).toEqual(['stockperp-testnet-simulation-v1']);
});
test('two tabs serialize reservations; a consumed nonce is never reused in the same millisecond', async ({
  context,
  page,
}) => {
  await context.addInitScript(() => {
    Date.now = () => 1800000000000;
  });
  const other = await context.newPage();
  await enter(page);
  await enter(other);
  await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeEnabled();
  await expect(other.getByRole('button', { name: '建立本地演練意圖' })).toBeEnabled();
  await Promise.all([
    page.getByRole('button', { name: '建立本地演練意圖' }).click(),
    other.getByRole('button', { name: '建立本地演練意圖' }).click(),
  ]);
  await page.getByRole('button', { name: '重新讀取本地記錄' }).click();
  await other.getByRole('button', { name: '重新讀取本地記錄' }).click();
  await expect(page.getByTestId('intent-card')).toHaveCount(1);
  await expect(other.getByTestId('intent-card')).toHaveCount(1);
  const first = await page.getByTestId('intent-nonce').textContent();
  await page.getByRole('button', { name: '放棄未發送意圖' }).click();
  await expect(page.getByTestId('intent-phase')).toHaveAttribute('data-phase', 'abandoned');
  await other.getByRole('button', { name: '重新讀取本地記錄' }).click();
  await other.getByRole('button', { name: '建立本地演練意圖' }).click();
  await expect(other.getByTestId('intent-card')).toHaveCount(2);
  expect(Number(await other.getByTestId('intent-nonce').first().textContent())).toBe(
    Number(first) + 1,
  );
  await page.reload();
  await expect(page.getByTestId('intent-card')).toHaveCount(2);
});
test('switching synthetic accounts hides old intents without deleting them', async ({ page }) => {
  await enter(page);
  await create(page);
  const id = await page.getByTestId('intent-id').textContent();
  await dispatch(page);
  await page.getByLabel('演練帳戶').selectOption('b');
  await expect(page.getByTestId('intent-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeEnabled();
  await page.getByLabel('演練帳戶').selectOption('a');
  await expect(page.getByTestId('intent-id')).toHaveText(id!);
  await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeDisabled();
});
test('transaction failure is visible and cannot return a usable intent or consume a nonce', async ({
  page,
}) => {
  await enter(page);
  await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeEnabled();
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('Simulated quota', 'QuotaExceededError');
    };
  });
  await page.getByRole('button', { name: '建立本地演練意圖' }).click();
  await expect(page.locator('main [role=alert]')).toBeVisible();
  await expect(page.getByTestId('intent-card')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('nonce-high-water')).toHaveText('0');
  await create(page);
});
test('unsupported locking and corrupt storage fail closed', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
  });
  await enter(page);
  await expect(page.locator('main [role=alert]')).toBeVisible();
  await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeDisabled();
});
test('corrupt version and disallowed persisted fields are not reset to a fresh nonce', async ({
  page,
}) => {
  await enter(page);
  await create(page);
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open('stockperp-testnet-simulation-v1');
      r.onsuccess = () => {
        const db = r.result,
          t = db.transaction('scopes', 'readwrite'),
          s = t.objectStore('scopes'),
          q = s.openCursor();
        q.onsuccess = () => {
          const c = q.result;
          if (c) c.update({ ...c.value, version: 999, signature: 'not-a-real-signature' });
        };
        t.oncomplete = () => {
          db.close();
          resolve();
        };
        t.onabort = () => reject(t.error);
      };
    });
  });
  await page.reload();
  await expect(page.locator('main [role=alert]')).toBeVisible();
  await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeDisabled();
});
for (const width of [1440, 390])
  test(`recovery lab visible without overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await enter(page);
    await create(page);
    await dispatch(page);
    await recover(page, 'partial');
    await expect(page.getByTestId('intent-phase')).toHaveAttribute(
      'data-phase',
      'partially_filled',
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `output/playwright/${process.env.STOCKPERP_QA_LABEL ?? 's2-05-06'}-recovery-${width}.png`,
      fullPage: true,
    });
  });
