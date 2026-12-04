import { expect, test } from '@playwright/test';
import { fixture } from '../helpers/account-data';
import { mockWallet, mockAccount } from '../helpers/browser-account';

test('wallet selection, rejection, Standard→Unified switch and local disconnect stay read-only', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockWallet(page);
  const requests = await mockAccount(page);
  await page.goto('/account');
  await expect(page.getByRole('option', { name: 'MetaMask', exact: true })).toBeAttached();
  expect(requests).toHaveLength(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { walletTest: { calls: unknown[] } }).walletTest.calls,
    ),
  ).toEqual([]);
  await page.getByLabel('錢包提供方').selectOption({ label: 'MetaMask' });
  await page.evaluate(() =>
    (window as unknown as { walletTest: { reject(name: string): void } }).walletTest.reject(
      'MetaMask',
    ),
  );
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '拒絕' })).toBeVisible();
  expect(requests).toHaveLength(0);
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByTestId('account-connection')).toContainText('LIVE');
  await expect(page.getByTestId('standard-balance-native')).toContainText('100');
  await expect(page.getByTestId('standard-balance-xyz')).toContainText('200');
  await expect(page.getByTestId('dex-xyz')).toContainText('Stop Limit');
  await page.screenshot({ path: 'output/playwright/account-standard.png', fullPage: true });
  await page.evaluate(
    (address) =>
      (
        window as unknown as { walletTest: { change(name: string, address: string): void } }
      ).walletTest.change('MetaMask', address),
    fixture.otherUser,
  );
  await expect(page.getByTestId('connected-address')).toHaveText(fixture.otherUser);
  await expect(page.getByTestId('balance-source')).toContainText('spot');
  await expect(page.getByTestId('account-connection')).toContainText('LIVE · 訂閱 6 / 確認 6');
  await expect(page.getByText('INVALID_ACCOUNT_FRAME', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('standard-balance-native')).toHaveCount(0);
  await expect(page.getByTestId('standard-balance-xyz')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'output/playwright/account-unified-mobile.png', fullPage: true });
  await page.getByRole('button', { name: '斷開本站連接' }).click();
  await expect(page.getByTestId('connected-address')).toHaveCount(0);
  await expect(page.getByTestId('dex-xyz')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  expect(errors).toEqual([]);
});
test('chooses Rabby and requires a new explicit connection after refresh', async ({ page }) => {
  await mockWallet(page);
  await mockAccount(page);
  await page.goto('/account');
  await page.getByLabel('錢包提供方').selectOption({ label: 'Rabby' });
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByTestId('account-mode')).toContainText('unified');
  const calls = await page.evaluate(
    () =>
      (window as unknown as { walletTest: { calls: { wallet: string; method: string }[] } })
        .walletTest.calls,
  );
  expect(calls.every((c) => c.wallet === 'Rabby')).toBe(true);
  await page.reload();
  await expect(page.getByTestId('connected-address')).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { walletTest: { calls: unknown[] } }).walletTest.calls,
    ),
  ).toEqual([]);
  await page.getByLabel('錢包提供方').selectOption({ label: 'Rabby' });
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByTestId('account-mode')).toContainText('unified');
});
test('no-extension and narrow screen states remain usable without network or prompts', async ({
  page,
}) => {
  const requests: string[] = [];
  await page.route('https://**/*', async (r) => {
    requests.push(r.request().url());
    await r.abort();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/account');
  await expect(page.getByText('未偵測到擴充錢包。', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '連接錢包（只讀）' })).toBeDisabled();
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('unknown mode keeps confirmed raw sources without claiming Standard balances', async ({
  page,
}) => {
  await mockWallet(page);
  await mockAccount(page, { mode: 'default' });
  await page.goto('/account');
  await page.getByLabel('錢包提供方').selectOption({ label: 'MetaMask' });
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByTestId('account-mode')).toContainText('default');
  await expect(page.getByTestId('account-connection')).toContainText('DEGRADED');
  await expect(page.getByTestId('balance-source')).toContainText('unconfirmed');
  await expect(page.getByTestId('standard-balance-xyz')).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('模式待確認');
  await expect(page.getByTestId('dex-xyz')).toContainText('xyz:NVDA');
});
test('failed XYZ state remains unavailable rather than zero or empty, while other sources render', async ({
  page,
}) => {
  await mockWallet(page);
  await mockAccount(page, { failXYZ: true });
  await page.goto('/account');
  await page.getByLabel('錢包提供方').selectOption({ label: 'MetaMask' });
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByTestId('source-xyz')).toContainText('HTTP_503', { timeout: 10_000 });
  await expect(page.getByTestId('source-native')).toContainText('已同步');
  await expect(page.getByTestId('standard-balance-xyz')).toContainText('Account value：—');
  await expect(page.getByTestId('dex-xyz').getByText('本次來源返回空持倉清單。')).toHaveCount(0);
});

test('Binance Unified account confirms all six streams and uses only the selected provider', async ({
  page,
}) => {
  await mockWallet(page);
  await page.addInitScript(
    ({ user }) => {
      const calls: string[] = [];
      Object.assign(window, {
        binanceCalls: calls,
        binancew3w: {
          ethereum: {
            request: async ({ method }: { method: string }) => {
              calls.push(method);
              return method === 'eth_chainId' ? '0x38' : [user];
            },
            on() {},
            removeListener() {},
          },
        },
      });
    },
    { user: fixture.user },
  );
  await mockAccount(page, { mode: 'unifiedAccount' });
  await page.goto('/account');
  await page.getByLabel('錢包提供方').selectOption('binance-injected');
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByTestId('connected-address')).toHaveText(fixture.user);
  await expect(page.getByTestId('account-connection')).toContainText('LIVE · 訂閱 6 / 確認 6');
  await expect(page.getByTestId('account-mode')).toContainText('unifiedAccount');
  await expect(page.getByTestId('balance-source')).toContainText('spot');
  await expect(page.getByText('INVALID_ACCOUNT_FRAME', { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as { binanceCalls: string[] }).binanceCalls),
  ).toEqual(['eth_requestAccounts', 'eth_chainId']);
  expect(
    await page.evaluate(
      () => (window as unknown as { walletTest: { calls: unknown[] } }).walletTest.calls,
    ),
  ).toEqual([]);
  await page.getByRole('button', { name: '斷開本站連接' }).click();
  await expect(page.getByTestId('connected-address')).toHaveCount(0);
});
