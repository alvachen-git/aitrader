import { expect, test, type Page } from '@playwright/test';
import { loadTestnetCaptures } from '../helpers/testnet';

async function fixtureNetwork(
  page: Page,
  options: { failMetadata?: boolean; failBook?: boolean } = {},
) {
  const captures = await loadTestnetCaptures();
  const requests: Record<string, unknown>[] = [];
  const forbidden: string[] = [];
  let failMetadata = options.failMetadata;
  let failBook = options.failBook;
  await page.route('https://api.hyperliquid.xyz/**', async (route) => {
    forbidden.push(route.request().url());
    await route.abort();
  });
  await page.route('https://api.hyperliquid-testnet.xyz/**', async (route) => {
    const payload = route.request().postDataJSON() as Record<string, unknown>;
    requests.push(payload);
    if (route.request().url() !== 'https://api.hyperliquid-testnet.xyz/info' || 'user' in payload) {
      forbidden.push(route.request().url());
      await route.abort();
      return;
    }
    if ((failMetadata && payload.type === 'meta') || (failBook && payload.type === 'l2Book')) {
      if (payload.type === 'meta') failMetadata = false;
      if (payload.type === 'l2Book') failBook = false;
      await route.fulfill({ status: 503, body: 'Synthetic unavailable' });
      return;
    }
    const capture = captures.find(
      ({ snapshot }) => JSON.stringify(snapshot.request) === JSON.stringify(payload),
    );
    if (!capture) {
      forbidden.push(JSON.stringify(payload));
      await route.abort();
      return;
    }
    await route.fulfill({ json: capture.snapshot.data });
  });
  return { requests, forbidden };
}

test('separate testnet market IDs, one-sided books and isolated restrictions', async ({ page }) => {
  const wire = await fixtureNetwork(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const response = await page.goto(
    '/market-check?network=mainnet&url=https://api.hyperliquid.xyz/exchange',
  );
  expect(response?.headers()['content-security-policy']).toContain(
    "connect-src 'self' https://api.hyperliquid-testnet.xyz/info",
  );
  await expect(page.getByText('Testnet · 只讀', { exact: true })).toBeVisible();
  await expect(page.getByTestId('book-status')).toBeVisible();
  await page.getByLabel('測試市場').selectOption('xyz:NVDA');
  await expect(page.getByTestId('asset-id')).toHaveText('750002');
  await expect(page.getByTestId('book-status')).toBeVisible();
  await page.getByLabel('測試市場').selectOption('xyz:TSLA');
  await expect(page.getByText('單邊委託簿', { exact: true })).toBeVisible();
  await expect(page.getByTestId('asset-id')).toHaveText('750001');
  await page.getByLabel('測試市場').selectOption('xyz:AMD');
  await expect(page.getByTestId('asset-id')).toHaveText('750014');
  await expect(page.getByText('此市場限制逐倉', { exact: false })).toBeVisible();
  await expect(page.getByText('單邊委託簿', { exact: true })).toBeVisible();
  expect(wire.forbidden).toEqual([]);
  expect(
    wire.requests.every((q) => ['perpDexs', 'meta', 'spotMeta', 'l2Book'].includes(String(q.type))),
  ).toBe(true);
  expect(errors).toEqual([]);
  await page.screenshot({
    path: `output/playwright/${process.env.STOCKPERP_QA_LABEL ?? 's2-05-06'}-baseline-desktop.png`,
    fullPage: true,
  });
});

test('metadata and book failures can be retried without keeping old market data', async ({
  page,
}) => {
  const wire = await fixtureNetwork(page, { failMetadata: true, failBook: true });
  await page.goto('/market-check');
  await expect(page.getByRole('alert').filter({ hasText: '元資料' })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新核對市場' })).toBeEnabled();
  await page.getByRole('button', { name: '重新核對市場' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '委託簿' })).toBeVisible();
  await page.getByRole('button', { name: '更新快照' }).click();
  await expect(page.getByTestId('book-status')).toBeVisible();
  await page.route('https://api.hyperliquid-testnet.xyz/info', async (route) => {
    const payload = route.request().postDataJSON();
    if (payload.type === 'l2Book') {
      await route.fulfill({ status: 503, body: 'error' });
      return;
    }
    await route.fallback();
  });
  await page.getByLabel('測試市場').selectOption('xyz:NVDA');
  await expect(page.getByRole('alert').filter({ hasText: '委託簿' })).toBeVisible();
  await expect(page.getByTestId('book-status')).toHaveCount(0);
  await page.unroute('https://api.hyperliquid-testnet.xyz/info');
  await page.getByRole('button', { name: '更新快照' }).click();
  await expect(page.getByTestId('book-status')).toBeVisible();
  expect(wire.forbidden).toEqual([]);
});

test('late book replies cannot replace the newly selected market; narrow view fits', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const wire = await fixtureNetwork(page);
  await page.goto('/market-check');
  await expect(page.getByTestId('book-status')).toBeVisible();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('https://api.hyperliquid-testnet.xyz/info', async (route) => {
    if (route.request().postDataJSON().coin === 'xyz:NVDA') await wait;
    await route.fallback();
  });
  await page.getByLabel('測試市場').selectOption('xyz:NVDA');
  await page.getByLabel('測試市場').selectOption('xyz:TSLA');
  await expect(page.getByText('單邊委託簿', { exact: true })).toBeVisible();
  release();
  await expect(page.getByRole('heading', { name: 'xyz:TSLA', exact: true })).toBeVisible();
  await expect(page.getByTestId('asset-id')).toHaveText('750001');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: `output/playwright/${process.env.STOCKPERP_QA_LABEL ?? 's2-05-06'}-baseline-mobile.png`,
    fullPage: true,
  });
  expect(wire.forbidden).toEqual([]);
});

test('CSP refuses mainnet and testnet exchange calls before they reach the network', async ({
  page,
}) => {
  const wire = await fixtureNetwork(page);
  await page.goto('/market-check');
  await expect(page.getByTestId('book-status')).toBeVisible();
  const results = await page.evaluate(async () => {
    const urls = [
      'https://api.hyperliquid.xyz/info',
      'https://api.hyperliquid-testnet.xyz/exchange',
    ];
    return Promise.all(
      urls.map(async (url) => {
        try {
          await fetch(url, { method: 'POST', body: '{}' });
          return 'allowed';
        } catch {
          return 'blocked';
        }
      }),
    );
  });
  expect(results).toEqual(['blocked', 'blocked']);
  expect(wire.forbidden).toEqual([]);
});

test('a newly received old source snapshot is stale immediately, without waiting for the clock tick', async ({
  page,
}) => {
  const now = new Date('2030-01-01T00:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  await fixtureNetwork(page);
  await page.goto('/market-check');
  await expect(page.getByTestId('book-status')).toContainText('陳舊快照');
  await page.getByRole('button', { name: '更新快照' }).click();
  await expect(page.getByTestId('book-status')).toContainText('陳舊快照');
});
