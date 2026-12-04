import { test, expect } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';

test('wallet list connects the chosen provider only; activation stays a separate explicit action', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.addInitScript(() => {
    const provider = (window as unknown as { binancew3w: { ethereum: object } }).binancew3w
      .ethereum;
    window.addEventListener('eip6963:requestProvider', () =>
      window.dispatchEvent(
        new CustomEvent('eip6963:announceProvider', {
          detail: {
            info: {
              uuid: '22222222-2222-4222-8222-222222222222',
              name: 'MetaMask',
              rdns: 'io.metamask',
            },
            provider: { ...provider },
          },
        }),
      ),
    );
  });
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
  await expect(
    dialog.getByText(/ApproveAgent|disconnected|legacy|HyperliquidSignTransaction/),
  ).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '啟用測試網交易', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '斷開連接', exact: true })).toHaveCount(0);
  await expect(dialog.locator('.sp-wallet-option')).toHaveCount(3);
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [320, 800],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.screenshot({ path: `output/playwright/wallet-dialog-v2/choose-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      await dialog
        .locator('img')
        .evaluateAll((els) =>
          els.every((el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0),
        ),
    ).toBe(true);
  }
  expect(wire.writes).toEqual([]);
  expect(
    await page.evaluate(
      () => (window as unknown as { syntheticWallet: { calls: string[] } }).syntheticWallet.calls,
    ),
  ).toEqual([]);
  await page.getByTestId('wallet-option-22222222-2222-4222-8222-222222222222').click();
  await expect(page.getByTestId('trade-wallet')).toContainText('MetaMask');
  await expect(dialog.getByRole('button', { name: '啟用測試網交易', exact: true })).toBeEnabled();
  expect(wire.writes).toEqual([]);
  expect(
    await page.evaluate(
      () => (window as unknown as { syntheticWallet: { calls: string[] } }).syntheticWallet.calls,
    ),
  ).not.toContain('eth_signTypedData_v4');
  await expect(dialog.locator('details')).not.toHaveAttribute('open');
  await page.screenshot({ path: 'output/playwright/wallet-dialog-v2/connected-320.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const copyTarget = await dialog
    .getByRole('button', { name: '複製地址', exact: true })
    .boundingBox();
  expect(copyTarget?.width).toBeGreaterThanOrEqual(44);
  expect(copyTarget?.height).toBeGreaterThanOrEqual(44);
  await dialog.getByText('授權詳情', { exact: true }).click();
  await page.screenshot({ path: 'output/playwright/wallet-dialog-v2/details-320.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: '斷開連接', exact: true }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('button', { name: '斷開連接', exact: true })).toBeInViewport();
  await dialog.getByText('授權詳情', { exact: true }).click();
  await dialog.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: 'output/playwright/wallet-dialog-v2/connected-1440.png' });
  await dialog.getByText('授權詳情', { exact: true }).click();
  await expect(dialog.getByText(/授權範圍不限 BTC/)).toBeVisible();
  await expect(dialog.getByText(/密鑰只保存在目前頁面/)).toBeVisible();
  await dialog.getByText('授權詳情', { exact: true }).click();
  await dialog.getByRole('button', { name: '先查看帳戶', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '開啟帳戶面板', exact: true })).toBeFocused();
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await dialog.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(wire.writes).toEqual(['approveAgent']);
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await expect(dialog.getByText('交易已啟用', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '啟用測試網交易', exact: true })).toHaveCount(0);
  await page.screenshot({ path: 'output/playwright/wallet-dialog-v2/ready-1440.png' });
  await dialog.getByRole('button', { name: '斷開連接', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: '連接錢包', exact: true })).toBeVisible();
  await expect(page.getByTestId('trade-session')).toContainText('尚無可用');
  expect(wire.forbidden).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('canceling a pending wallet request restores choices and closing the dialog cancels too', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.addInitScript(() => {
    const p = (
      window as unknown as {
        binancew3w: { ethereum: { request(input: { method: string }): Promise<unknown> } };
      }
    ).binancew3w.ethereum;
    const request = p.request;
    p.request = (input) =>
      input.method === 'eth_requestAccounts' ? new Promise(() => {}) : request(input);
  });
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await expect(page.getByRole('status').filter({ hasText: '確認連接' })).toBeVisible();
  await page.screenshot({ path: 'output/playwright/wallet-dialog-v2/connecting.png' });
  await page.getByRole('button', { name: '取消連接', exact: true }).click();
  await expect(page.getByTestId('wallet-option-binance-injected')).toBeEnabled();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await expect(page.getByTestId('wallet-option-binance-injected')).toBeEnabled();
  await expect(page.getByRole('button', { name: '取消連接', exact: true })).toHaveCount(0);
  expect(wire.writes).toEqual([]);
});

test('connection rejection stays readable and English mobile wallet selection fits', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.addInitScript(() => {
    const p = (
      window as unknown as {
        binancew3w: { ethereum: { request(input: { method: string }): Promise<unknown> } };
      }
    ).binancew3w.ethereum;
    const request = p.request;
    p.request = (input) =>
      input.method === 'eth_requestAccounts' ? Promise.reject({ code: 4001 }) : request(input);
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/trade');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByRole('button', { name: 'Open account panel', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await expect(page.getByRole('alert')).toHaveText(
    'Connection declined. Select a wallet to try again.',
  );
  await expect(page.getByTestId('wallet-option-binance-injected')).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'output/playwright/wallet-dialog-v2/rejected-en-320.png' });
  expect(wire.writes).toEqual([]);
});
