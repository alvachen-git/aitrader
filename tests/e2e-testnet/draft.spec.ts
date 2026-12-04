import { expectPublicStorageOnly } from '../helpers/browser-storage';
import { expect, test, type Page } from '@playwright/test';
import { loadTestnetCaptures } from '../helpers/testnet';

async function fixtureMarket(page: Page) {
  const captures = await loadTestnetCaptures();
  const requests: Record<string, unknown>[] = [],
    forbidden: string[] = [];
  await page.addInitScript(() => {
    Object.defineProperty(window, 'ethereum', {
      value: {
        request() {
          throw new Error('Wallet invocation is forbidden in S2-02');
        },
      },
    });
  });
  await page.route('https://api.hyperliquid.xyz/**', async (route) => {
    forbidden.push(route.request().url());
    await route.abort();
  });
  await page.route('https://api.hyperliquid-testnet.xyz/**', async (route) => {
    const request = route.request().postDataJSON() as Record<string, unknown>;
    requests.push(request);
    if (route.request().url() !== 'https://api.hyperliquid-testnet.xyz/info' || 'user' in request) {
      forbidden.push(JSON.stringify(request));
      await route.abort();
      return;
    }
    const capture = captures.find(
      ({ snapshot }) => JSON.stringify(snapshot.request) === JSON.stringify(request),
    );
    if (!capture) {
      forbidden.push(JSON.stringify(request));
      await route.abort();
      return;
    }
    const data = structuredClone(capture.snapshot.data);
    // Synthetic fresh timestamp for this UI exercise; raw recorded fixture files remain untouched.
    if (request.type === 'l2Book')
      (data as { time: number }).time = await page.evaluate(() => Date.now());
    await route.fulfill({ json: data });
  });
  return { requests, forbidden };
}
async function enter(page: Page, price = '60000', quantity = '0.001') {
  await page.getByLabel('限價', { exact: true }).fill(price);
  await page.getByLabel('草稿數量').fill(quantity);
  await page.getByRole('button', { name: '校驗並預覽' }).click();
}

test('canonical exact draft preview is local and explicitly cannot submit', async ({ page }) => {
  const wire = await fixtureMarket(page),
    errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/market-check');
  await expect(page.getByTestId('book-status')).toBeVisible();
  const before = wire.requests.length;
  await enter(page, ' 060000.00 ', '0.00100');
  await expect(page.getByTestId('draft-phase')).toHaveAttribute('data-phase', 'preview');
  await expect(page.getByTestId('preview-price')).toHaveText('60000');
  await expect(page.getByTestId('preview-quantity')).toHaveText('0.001');
  await expect(page.getByTestId('preview-notional')).toHaveText('60');
  await expect(page.getByText('帳戶模式與可用保證金尚未核對。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /簽名|提交|下單/ })).toHaveCount(0);
  await page.getByLabel('草稿數量').fill('0.002');
  await expect(page.getByTestId('draft-preview')).toHaveCount(0);
  await expect(page.getByTestId('draft-phase')).toHaveAttribute('data-phase', 'draft');
  expect(wire.requests.length).toBe(before);
  expect(wire.forbidden).toEqual([]);
  expect(errors).toEqual([]);
  await expectPublicStorageOnly(page);
});

test('invalid exponent, zero, minimum notional, significant figures and precision are visible', async ({
  page,
}) => {
  await fixtureMarket(page);
  await page.goto('/market-check');
  await expect(page.getByTestId('book-status')).toBeVisible();
  await enter(page, '1e5', '0');
  await expect(page.locator('[data-code="INVALID_PRICE"]')).toBeVisible();
  await expect(page.locator('[data-code="INVALID_QUANTITY"]')).toBeVisible();
  await enter(page, '100', '0.001');
  await expect(page.locator('[data-code="MIN_NOTIONAL"]')).toBeVisible();
  await enter(page, '60000.1', '0.001');
  await expect(page.locator('[data-code="PRICE_SIGNIFICANT_FIGURES"]')).toBeVisible();
  await enter(page, '60000', '0.001001');
  await expect(page.locator('[data-code="QUANTITY_DECIMALS"]')).toBeVisible();
  await expect(page.getByTestId('draft-preview')).toHaveCount(0);
});

test('refresh revokes preview, market change clears inputs, and reload clears in-memory drafts', async ({
  page,
}) => {
  await fixtureMarket(page);
  await page.goto('/market-check');
  await expect(page.getByTestId('book-status')).toBeVisible();
  await enter(page);
  await expect(page.getByTestId('draft-preview')).toBeVisible();
  await page.getByRole('button', { name: '更新快照' }).click();
  await expect(page.getByTestId('draft-phase')).toHaveAttribute('data-phase', 'invalidated');
  await expect(page.getByTestId('draft-preview')).toHaveCount(0);
  await expect(page.getByTestId('book-status')).toBeVisible();
  await page.getByRole('button', { name: '校驗並預覽' }).click();
  await expect(page.getByTestId('draft-preview')).toBeVisible();
  await page.getByLabel('測試市場').selectOption('xyz:NVDA');
  await expect(page.getByLabel('限價', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('草稿數量')).toHaveValue('');
  await expect(page.getByTestId('draft-preview')).toHaveCount(0);
  await expect(page.getByTestId('book-status')).toBeVisible();
  await enter(page, '100', '1');
  await expect(page.getByTestId('draft-preview')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('book-status')).toBeVisible();
  await expect(page.getByLabel('限價', { exact: true })).toHaveValue('');
});

test('preview expires and refreshed data cannot silently restore it', async ({ page }) => {
  const time = new Date('2030-01-01T00:00:00Z');
  await page.clock.install({ time });
  await page.clock.pauseAt(time);
  await fixtureMarket(page);
  await page.goto('/market-check');
  await expect(page.getByTestId('book-status')).toBeVisible();
  await enter(page);
  await expect(page.getByTestId('draft-preview')).toBeVisible();
  await page.clock.fastForward(30_000);
  await expect(page.getByTestId('draft-phase')).toHaveAttribute('data-phase', 'invalidated');
  await expect(page.getByTestId('draft-preview')).toHaveCount(0);
  await page.getByRole('button', { name: '校驗並預覽' }).click();
  await expect(page.locator('[data-code="BOOK_STALE_OR_FUTURE"]')).toBeVisible();
  await page.getByRole('button', { name: '更新快照' }).click();
  await expect(page.getByTestId('book-status')).toBeVisible();
  await expect(page.getByTestId('draft-preview')).toHaveCount(0);
  await page.getByRole('button', { name: '校驗並預覽' }).click();
  await expect(page.getByTestId('draft-preview')).toBeVisible();
});

test('one-sided opens fail while reduce-only math retains explicit position and mode prerequisites', async ({
  page,
}) => {
  await fixtureMarket(page);
  await page.goto('/market-check');
  await expect(page.getByTestId('book-status')).toBeVisible();
  await page.getByLabel('測試市場').selectOption('xyz:AMD');
  await expect(page.getByText('單邊委託簿', { exact: true })).toBeVisible();
  await enter(page, '100', '1');
  await expect(page.locator('[data-code="BOOK_ONE_SIDED"]')).toBeVisible();
  await expect(page.getByTestId('draft-preview')).toHaveCount(0);
  await page.getByLabel('僅減倉（Reduce-only）').check();
  await page.getByRole('button', { name: '校驗並預覽' }).click();
  await expect(page.getByTestId('draft-preview')).toBeVisible();
  await expect(page.locator('[data-code="POSITION_UNVERIFIED"]')).toBeVisible();
  await expect(page.locator('[data-code="ISOLATED_ACCOUNT_REQUIRED"]')).toBeVisible();
  await expect(page.locator('[data-code="BOOK_ONE_SIDED"]')).toBeVisible();
});

for (const width of [1440, 390])
  test(`draft and preview fit ${width}px without horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixtureMarket(page);
    await page.goto('/market-check');
    await expect(page.getByTestId('book-status')).toBeVisible();
    await enter(page, '123456789012345678901234567890', '1');
    await expect(page.getByTestId('draft-preview')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `output/playwright/${process.env.STOCKPERP_QA_LABEL ?? 's2-05-06'}-draft-${width}.png`,
      fullPage: true,
    });
  });
