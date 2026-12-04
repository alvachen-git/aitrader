import { expect, test } from '@playwright/test';
import { mockTerminal } from '../helpers/browser-market';

test('home discovers default candidate, routes to it, and never requests a wallet automatically', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const wire = await mockTerminal(page);
  await page.addInitScript(() =>
    Object.assign(window, {
      ethereum: {
        request() {
          throw new Error('Unexpected wallet request');
        },
        on() {},
        removeListener() {},
      },
    }),
  );
  await page.goto('/');
  await expect(page).toHaveURL(/\/trade\/xyz\/NVDA$/);
  await expect(page.getByTestId('terminal-connection')).toContainText('Live');
  await expect(page.getByTestId('terminal-last')).toHaveText('123.05');
  await expect(page.getByTestId('terminal-mark')).toHaveText('123');
  await expect(page.getByTestId('terminal-oracle')).toHaveText('122');
  await expect(page.getByTestId('price-chart')).toHaveAttribute('data-bars', '120');
  expect(wire.requests.some((q) => 'user' in q)).toBe(false);
  expect(wire.open.size).toBe(1);
  expect(errors).toEqual([]);
});
test('home selects a discovered available candidate rather than assuming NVDA exists', async ({
  page,
}) => {
  await mockTerminal(page, { missing: ['xyz:NVDA'] });
  await page.goto('/');
  await expect(page).toHaveURL(/\/trade\/xyz\/TSLA$/);
  await expect(page.getByTestId('terminal-symbol')).toContainText('TSLA');
});
