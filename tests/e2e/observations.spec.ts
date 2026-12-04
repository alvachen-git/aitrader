import { expect, test } from '@playwright/test';
import { mockTerminal } from '../helpers/browser-market';

test('decimal depth, partial coverage and funding directions preserve language but reset with market', async ({
  page,
}) => {
  const wire = await mockTerminal(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/trade/xyz/NVDA');
  await expect(page.getByTestId('terminal-connection')).toContainText('Live');
  const size = page.getByTestId('observation-size'),
    notional = page.getByTestId('observation-notional');
  await size.fill('3');
  await expect(page.getByTestId('depth-full-vwap')).toHaveText('≈ 123.133333333333333333');
  await expect(page.getByTestId('depth-notional')).toHaveText('369.4');
  await page.getByRole('button', { name: 'Sell · bids', exact: true }).click();
  await expect(page.getByTestId('depth-notional')).toHaveText('368.45');
  await expect(page.getByTestId('depth-offset')).toContainText('≈ -');
  await page.getByRole('button', { name: 'Buy · asks', exact: true }).click();
  await size.fill('50');
  await expect(page.getByTestId('depth-full-vwap')).toHaveText('—');
  // All twelve returned ask levels, not only the ten visible rows.
  await expect(page.getByTestId('depth-covered')).toHaveText('43.8');
  await expect(page.getByTestId('depth-uncovered')).toHaveText('6.2');
  await expect(page.getByTestId('depth-coverage')).toHaveText('87.6%');
  await size.fill('0.0001');
  await expect(page.getByTestId('depth-result')).toHaveCount(0);
  await expect(
    page.getByText('Quantity exceeds the contract decimal limit; it has not been rounded.'),
  ).toBeVisible();
  await size.fill('3');
  await notional.fill('10000');
  await expect(page.getByTestId('funding-rate')).toHaveText('-0.001');
  await expect(page.getByTestId('funding-result')).toContainText('Estimated receipt');
  await expect(page.getByTestId('funding-amount')).toHaveText('0.1 USD');
  await page.getByRole('button', { name: 'Short', exact: true }).click();
  await expect(page.getByTestId('funding-result')).toContainText('Estimated payment');
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(size).toHaveValue('3');
  await expect(notional).toHaveValue('10000');
  await expect(page.getByTestId('funding-result')).toContainText('支付');
  await expect(page.getByTestId('funding-amount')).toHaveText('0.1 USD');
  await page.getByRole('link', { name: /TSLA XYZ/ }).click();
  await expect(size).toHaveValue('');
  await expect(notional).toHaveValue('');
  await expect(page.getByTestId('depth-result')).toHaveCount(0);
  await expect(page.getByTestId('funding-result')).toHaveCount(0);
  expect(wire.requests.every((q) => !('user' in q))).toBe(true);
  expect(errors).toEqual([]);
});

test('stale book clears estimates and fresh source data restores them', async ({ page }) => {
  const wire = await mockTerminal(page);
  await page.goto('/trade/xyz/NVDA');
  await expect(page.getByTestId('terminal-connection')).toContainText('Live');
  await page.getByTestId('observation-size').fill('1');
  await page.getByTestId('observation-notional').fill('10000');
  await expect(page.getByTestId('depth-result')).toBeVisible();
  wire.staleBooks(true);
  await expect(page.getByTestId('depth-result')).toHaveCount(0, { timeout: 12000 });
  await expect(
    page.getByText('Book is stale; the previous estimate has been cleared.'),
  ).toBeVisible();
  wire.staleBooks(false);
  await expect(page.getByTestId('depth-result')).toBeVisible();
  wire.pauseContexts(true);
  await expect(page.getByTestId('funding-result')).toHaveCount(0, { timeout: 22000 });
  wire.pauseContexts(false);
  await expect(page.getByTestId('funding-result')).toBeVisible({ timeout: 10000 });
});

for (const rate of [null, '0'])
  test(`missing funding is distinct from zero (${rate})`, async ({ page }) => {
    await mockTerminal(page, { funding: rate, oneSided: true });
    await page.goto('/trade/xyz/NVDA');
    await page.getByTestId('observation-notional').fill('10000');
    await page.getByTestId('observation-size').fill('1');
    await expect(
      page.getByText('One-sided book; no two-sided estimate is available.'),
    ).toBeVisible();
    await expect(page.getByTestId('depth-result')).toHaveCount(0);
    if (rate === null) {
      await expect(page.getByTestId('funding-rate')).toHaveText('—');
      await expect(page.getByText('Funding rate unavailable; missing is not zero.')).toBeVisible();
      await expect(page.getByTestId('funding-result')).toHaveCount(0);
    } else {
      await expect(page.getByTestId('funding-result')).toContainText('Zero at the current rate');
      await expect(page.getByTestId('funding-amount')).toHaveText('0 USD');
    }
  });

for (const width of [1440, 390])
  test(`filled observation tools fit ${width}px in both languages`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockTerminal(page);
    await page.goto('/trade/xyz/NVDA');
    await expect(page.getByTestId('terminal-connection')).toContainText('Live');
    await page.getByTestId('observation-size').fill('50');
    await page.getByTestId('observation-notional').fill('10000');
    for (const language of ['en', 'zh-TW']) {
      await page.getByLabel('Language').selectOption(language);
      await expect(page.getByTestId('depth-covered')).toHaveText('43.8');
      await expect(page.getByTestId('funding-amount')).toHaveText('0.1 USD');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page
        .locator('.terminal-observations')
        .screenshot({ path: `output/playwright/observations-${width}-${language}-synthetic.png` });
    }
  });
