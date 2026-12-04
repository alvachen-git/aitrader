import { expect, test } from '@playwright/test';
import { mockTerminal } from '../helpers/browser-market';
import { mockWallet } from '../helpers/browser-account';
import { fixture } from '../helpers/account-data';

test('direct routes, language, interval and market switches keep one page lifecycle', async ({
  page,
}) => {
  // Exercise the actual shared 290-weight rolling budget, including its queue.
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const wire = await mockTerminal(page);
  await mockWallet(page);
  await page.goto('/trade/xyz/AMD');
  await expect(page.getByTestId('terminal-connection')).toContainText('Live');
  await expect(page.getByTestId('terminal-last')).toHaveText('210.05');
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  await page.getByLabel('Wallet provider').selectOption({ label: 'MetaMask' });
  await page.getByRole('button', { name: 'Connect (read only)', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Connected', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('terminal-address')).toHaveText(fixture.user);
  await expect(page.getByTestId('terminal-positions-xyz')).toContainText('xyz:NVDA');
  const walletCalls = await page.evaluate(
    () => (window as unknown as { walletTest: { calls: unknown[] } }).walletTest.calls.length,
  );
  for (const symbol of ['NVDA', 'TSLA', 'AMD']) {
    await page.getByRole('link', { name: new RegExp(symbol + ' XYZ') }).click();
    await expect(page.getByTestId('terminal-symbol')).toContainText(symbol);
    await expect(page.getByTestId('terminal-orderbook')).toHaveAttribute(
      'data-coin',
      'xyz:' + symbol,
    );
    await expect(page.getByTestId('terminal-connection')).toContainText('Live', {
      timeout: 75_000,
    });
  }
  await page.getByRole('button', { name: '15m', exact: true }).click();
  await expect(page.getByTestId('price-chart')).toHaveAttribute('data-bars', '120', {
    timeout: 75_000,
  });
  // WS candles can arrive before the HTTP request is admitted by the budget.
  await expect
    .poll(
      () => wire.requests.some((q) => q.type === 'candleSnapshot' && q.req.interval === '15m'),
      { timeout: 75_000 },
    )
    .toBe(true);
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.getByRole('heading', { name: '委託簿' })).toBeVisible();
  await expect(page.getByTestId('terminal-last')).toHaveText('210.05');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-TW');
  await page.getByRole('button', { name: '餘額', exact: true }).click();
  // Public baseline completion does not imply a fresh account mode. Under the
  // real shared budget the mode can expire while the remaining reads queue;
  // wait for the next account refresh, preserving the unknown-mode guard.
  await expect(page.getByTestId('terminal-balance-native')).toContainText('100', {
    timeout: 75_000,
  });
  await expect(page.getByTestId('terminal-balance-xyz')).toContainText('200');
  await page.getByRole('button', { name: '未成交委託', exact: true }).click();
  await expect(page.getByTestId('terminal-orders-xyz')).toContainText('xyz:NVDA');
  await expect(page.getByTestId('terminal-orders-xyz')).toContainText('Price above 100');
  expect(
    await page.evaluate(
      () => (window as unknown as { walletTest: { calls: unknown[] } }).walletTest.calls.length,
    ),
  ).toBe(walletCalls);
  await expect.poll(() => wire.open.size).toBe(2);
  expect([...wire.desired.values()].reduce((sum, set) => sum + set.size, 0)).toBe(12);
  await page.goto('/account');
  await expect.poll(() => wire.open.size).toBe(0);
  expect(errors).toEqual([]);
});

test('unavailable route retains wallet and all existing positions; no fabricated protocol coin', async ({
  page,
}) => {
  const wire = await mockTerminal(page, { delisted: ['xyz:TSLA'] });
  await mockWallet(page);
  await page.goto('/trade/xyz/NVDA');
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  await page.getByLabel('Wallet provider').selectOption({ label: 'Rabby' });
  await page.getByRole('button', { name: 'Connect (read only)', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Connected', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('terminal-account-mode')).toContainText('unified');
  await page.getByRole('link', { name: /TSLA XYZ/ }).click();
  await expect(page.getByRole('heading', { name: 'Market unavailable' })).toBeVisible();
  await expect(page.getByTestId('terminal-address')).toHaveText(fixture.otherUser);
  await expect(page.getByTestId('terminal-positions-xyz')).toContainText('xyz:NVDA');
  await expect(page.getByTestId('terminal-last')).toHaveCount(0);
  await page.getByRole('button', { name: 'Balances', exact: true }).click();
  await expect(page.getByText('Balance source: spot.', { exact: false })).toBeVisible();
  await expect(page.getByTestId('terminal-balance-xyz')).toHaveCount(0);
  await page.goto('/trade/other/NVDA');
  await expect(page.getByRole('heading', { name: 'Market unavailable' })).toBeVisible();
  expect(wire.requests.every((q) => !('coin' in q) || String(q.coin) !== 'other:NVDA')).toBe(true);
});

test('empty and one-sided data keep explicit states and never substitute Mark for Last', async ({
  page,
}) => {
  await mockTerminal(page, { emptyCandles: true, oneSided: true, noTrades: true });
  await page.goto('/trade/xyz/NVDA');
  await expect(page.getByText('No candles returned for this window.')).toBeVisible();
  await expect(page.getByText('One-sided order book', { exact: true })).toBeVisible();
  await expect(page.getByTestId('terminal-last')).toHaveText('—');
  await expect(page.getByTestId('terminal-mark')).toHaveText('123');
  await expect(page.locator('.terminal-book-mid strong')).toHaveText('—');
});

test('metadata failure and no available candidates give retryable unavailable pages', async ({
  page,
}) => {
  await mockTerminal(page, { failMetadata: true });
  await page.goto('/');
  await expect(
    page.getByText('Market metadata could not be verified.', { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry discovery' }).first()).toBeEnabled();
  await page.unrouteAll();
  await mockTerminal(page, { missing: ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'] });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'No available candidate markets' })).toBeVisible();
});

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
  [390, 844],
] as const)
  test(`terminal is readable at ${width}x${height} in both languages`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mockTerminal(page);
    await page.goto('/trade/xyz/NVDA');
    await expect(page.getByTestId('terminal-connection')).toContainText('Live');
    await expect(page.locator('canvas').first()).toBeVisible();
    for (const lang of ['en', 'zh-TW']) {
      await page.locator('#terminal-language').selectOption(lang);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await expect(page.getByTestId('terminal-last')).toBeVisible();
      await page.screenshot({
        path: `output/playwright/terminal-${width}-${lang}-synthetic.png`,
        fullPage: true,
      });
    }
  });
