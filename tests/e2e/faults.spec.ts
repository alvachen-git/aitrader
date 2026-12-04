import { expect, test, type Page } from '@playwright/test';
import { mockTerminal } from '../helpers/browser-market';
import { mockWallet } from '../helpers/browser-account';
import { fixture } from '../helpers/account-data';

async function connect(page: Page) {
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  await page.getByLabel('Wallet provider').selectOption({ label: 'MetaMask' });
  await page.getByRole('button', { name: 'Connect (read only)', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Connected', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
}

test('30 seconds of transport outage clears calculations, preserves risk and recovers both sessions', async ({
  page,
}) => {
  test.setTimeout(210000);
  const wire = await mockTerminal(page);
  await mockWallet(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/trade/xyz/NVDA');
  await connect(page);
  await expect(page.getByTestId('terminal-positions-xyz')).toContainText('xyz:NVDA');
  await expect(page.getByTestId('terminal-connection')).toContainText('Live');
  await page.getByTestId('observation-size').fill('1');
  await page.getByTestId('observation-notional').fill('10000');
  await expect(page.getByTestId('depth-result')).toBeVisible();
  await expect(page.getByTestId('funding-result')).toBeVisible();
  const offlineAt = Date.now();
  wire.setOffline(true);
  await expect(page.getByTestId('terminal-connection')).not.toContainText('Live');
  await expect(page.getByTestId('depth-result')).toHaveCount(0);
  await expect(page.getByTestId('funding-result')).toHaveCount(0);
  // Existing position facts remain visible with unavailable/stale status.
  await expect(page.getByTestId('terminal-positions-xyz')).toContainText('xyz:NVDA');
  await expect(page.getByTestId('terminal-account-mode')).toContainText('unknown');
  await page.screenshot({ path: 'output/playwright/s107-offline-synthetic.png', fullPage: true });
  await page.waitForTimeout(Math.max(0, 30000 - (Date.now() - offlineAt)));
  expect(Date.now() - offlineAt).toBeGreaterThanOrEqual(30000);
  expect(
    Number(await page.getByTestId('terminal-diagnostics').getAttribute('data-weight')),
  ).toBeLessThanOrEqual(290);
  wire.setOffline(false);
  await expect(page.getByTestId('terminal-connection')).toContainText('Live', { timeout: 90000 });
  await expect(page.getByTestId('depth-result')).toBeVisible();
  await expect(page.getByTestId('funding-result')).toBeVisible();
  await expect(page.getByTestId('terminal-account-mode')).toContainText('standard', {
    timeout: 75000,
  });
  await expect.poll(() => wire.open.size).toBe(2);
  expect(wire.maxSockets).toBeLessThanOrEqual(2);
  expect([...wire.desired.values()].reduce((n, s) => n + s.size, 0)).toBe(12);
  await page.screenshot({ path: 'output/playwright/s107-recovered-synthetic.png', fullPage: true });
  await page.goto('/account');
  await expect.poll(() => wire.open.size).toBe(0);
  expect(errors).toEqual([]);
});

test('late address A response cannot overwrite B in the full terminal', async ({ page }) => {
  const wire = await mockTerminal(page);
  await mockWallet(page);
  wire.holdAccounts(fixture.user);
  await page.goto('/trade/xyz/NVDA');
  await connect(page);
  await expect.poll(() => wire.heldCount).toBeGreaterThan(0);
  await page.evaluate(
    (address) =>
      (
        window as unknown as { walletTest: { change(wallet: string, address: string): void } }
      ).walletTest.change('MetaMask', address),
    fixture.otherUser,
  );
  await expect(page.getByTestId('terminal-address')).toHaveText(fixture.otherUser);
  wire.releaseAccounts();
  await expect(page.getByTestId('terminal-account-mode')).toContainText('unified', {
    timeout: 15000,
  });
  await page.getByRole('button', { name: 'Balances', exact: true }).click();
  await expect(page.getByText('Balance source: spot.', { exact: false })).toBeVisible();
  await expect(page.getByTestId('terminal-balance-native')).toHaveCount(0);
  await expect(page.getByTestId('terminal-balance-xyz')).toHaveCount(0);
  await expect(page.getByTestId('terminal-address')).toHaveText(fixture.otherUser);
  await page.reload();
  await expect(page.getByTestId('terminal-address')).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { walletTest: { calls: unknown[] } }).walletTest.calls,
    ),
  ).toEqual([]);
});

test('XYZ HTTP 429 is explicit and recovers without fabricating an empty account', async ({
  page,
}) => {
  test.setTimeout(120000);
  const wire = await mockTerminal(page);
  await mockWallet(page);
  wire.failXYZ(429);
  await page.goto('/trade/xyz/NVDA');
  await connect(page);
  await expect(page.getByTestId('terminal-account-mode')).toContainText('standard');
  await page.getByRole('button', { name: 'Balances', exact: true }).click();
  await expect(page.getByTestId('terminal-balance-native')).toContainText('100');
  // Both XYZ HTTP and its WS source are unavailable; other sources still render.
  await expect(page.getByText('HTTP_429', { exact: false })).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('terminal-balance-xyz')).not.toContainText('200');
  wire.failXYZ(null);
  await page.getByRole('button', { name: 'Recheck account', exact: true }).click();
  await expect(page.getByTestId('terminal-balance-xyz')).toContainText('200', { timeout: 75000 });
});

test('visibility lifecycle pauses sockets and rechecks the current wallet before resuming', async ({
  page,
}) => {
  test.setTimeout(120000);
  const wire = await mockTerminal(page);
  await mockWallet(page);
  await page.goto('/trade/xyz/NVDA');
  await connect(page);
  await expect.poll(() => wire.open.size).toBe(2);
  // Explicit synthetic visibility stimulus, not evidence of a real OS tab switch.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => wire.open.size).toBe(0);
  await expect(page.getByTestId('terminal-connection')).toContainText('Paused');
  await page.evaluate((address) => {
    (
      window as unknown as { walletTest: { change(wallet: string, address: string): void } }
    ).walletTest.change('MetaMask', address);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
  }, fixture.otherUser);
  await expect(page.getByTestId('terminal-address')).toHaveText(fixture.otherUser);
  await expect(page.getByTestId('terminal-account-mode')).toContainText('unified', {
    timeout: 75000,
  });
  await expect(page.getByTestId('terminal-connection')).toContainText('Live', { timeout: 75000 });
  expect(wire.maxSockets).toBeLessThanOrEqual(2);
});

test('twenty real-time market and interval changes return to one public socket and six subscriptions', async ({
  page,
}) => {
  test.setTimeout(900000);
  const wire = await mockTerminal(page),
    errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/trade/xyz/NVDA');
  let coin = 'xyz:NVDA',
    interval = '1m';
  for (let i = 0; i < 20; i++) {
    const previous = Number(
      await page.getByTestId('terminal-diagnostics').getAttribute('data-generation'),
    );
    if (i % 2 === 0) {
      const symbol = ['TSLA', 'AMD', 'NVDA'][Math.floor(i / 2) % 3]!;
      coin = 'xyz:' + symbol;
      await page.getByRole('link', { name: new RegExp(symbol + ' XYZ') }).click();
    } else {
      interval = interval === '1m' ? '15m' : '1m';
      await page.getByRole('button', { name: interval, exact: true }).click();
    }
    await expect
      .poll(async () =>
        Number(await page.getByTestId('terminal-diagnostics').getAttribute('data-generation')),
      )
      .toBeGreaterThan(previous);
    await expect(page.getByTestId('terminal-connection')).toContainText('Live', { timeout: 75000 });
    await expect(page.getByTestId('terminal-orderbook')).toHaveAttribute('data-coin', coin);
    await expect(page.getByTestId('price-chart')).toHaveAttribute('data-bars', '120');
    const current = [...wire.desired.values()].flatMap((set) => [...set].map((v) => JSON.parse(v)));
    expect(current.find((s) => s.type === 'candle')).toMatchObject({ coin, interval });
    expect(current).toHaveLength(6);
    expect(wire.open.size).toBe(1);
    expect(
      Number(await page.getByTestId('terminal-diagnostics').getAttribute('data-weight')),
    ).toBeLessThanOrEqual(290);
  }
  expect(wire.maxSockets).toBe(1);
  expect(errors).toEqual([]);
  await page.goto('/account');
  await expect.poll(() => wire.open.size).toBe(0);
});
