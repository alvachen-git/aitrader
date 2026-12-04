import { expect, test } from '@playwright/test';
import { mockBinanceRelay } from '../helpers/binance-relay';

test('real SDK renders QR; cancel destroys relay context and retry works without persisting sessions', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const relay = await mockBinanceRelay(page);
  const requests: string[] = [];
  await page.route('https://api.hyperliquid.xyz/**', async (route) => {
    requests.push(route.request().url());
    await route.abort();
  });
  await page.goto('/account');
  expect(relay.sockets).toHaveLength(0);
  await page.getByLabel('錢包提供方').selectOption('binance-qr');
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  const frame = page.frameLocator('iframe[title="Binance Wallet 官方連接視窗"]');
  await expect(frame.locator('svg.rounded-\\[6px\\]')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => relay.methods).toEqual(['wc_sessionRequest']);
  expect(requests).toEqual([]);
  await page.getByRole('button', { name: '取消掃碼' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => relay.closed.size).toBe(relay.sockets.length);
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(frame.locator('svg.rounded-\\[6px\\]')).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(page.locator('iframe')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('connected-address')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('actual SDK handles phone rejection, approval, account change and disconnect with memory-only storage', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const relay = await mockBinanceRelay(page, ['reject', 'approve']);
  await page.route('https://api.hyperliquid.xyz/**', (route) => route.abort());
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', () => {});
  await page.goto('/account');
  await page.getByLabel('錢包提供方').selectOption('binance-qr');
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '拒絕' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('iframe')).toHaveCount(0);
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  await expect(page.getByTestId('connected-address')).toHaveText(
    '0x1111111111111111111111111111111111111111',
    { timeout: 15_000 },
  );
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('connect-session'))).toBeNull();
  relay.update(['0x2222222222222222222222222222222222222222']);
  await expect(page.getByTestId('connected-address')).toHaveText(
    '0x2222222222222222222222222222222222222222',
  );
  await page.getByRole('button', { name: '斷開本站連接' }).click();
  await expect(page.getByTestId('connected-address')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => relay.closed.size).toBe(relay.sockets.length);
  expect(relay.methods).toEqual(['wc_sessionRequest', 'wc_sessionRequest', 'wc_sessionUpdate']);
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  expect(errors).toEqual([]);
});

test('wallet frame refuses transaction RPC and parent ignores forged events', async ({ page }) => {
  const relay = await mockBinanceRelay(page);
  await page.goto('/account');
  // A same-origin message from the parent window is not a message from the owned iframe.
  await page.evaluate(() =>
    window.postMessage(
      {
        channel: 'stockperp-binance-read-v1',
        type: 'event',
        event: 'accountsChanged',
        value: ['0x1111111111111111111111111111111111111111'],
      },
      location.origin,
    ),
  );
  await expect(page.getByTestId('connected-address')).toHaveCount(0);
  await page.getByLabel('錢包提供方').selectOption('binance-qr');
  await page.getByRole('button', { name: '連接錢包（只讀）' }).click();
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('svg.rounded-\\[6px\\]')).toBeVisible({ timeout: 15_000 });
  const rejected = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const child = document.querySelector('iframe')!.contentWindow!;
        const listener = (event: MessageEvent) => {
          if (event.source === child && event.data?.id === 9876) {
            window.removeEventListener('message', listener);
            resolve(event.data.error === true);
          }
        };
        window.addEventListener('message', listener);
        child.postMessage(
          {
            channel: 'stockperp-binance-read-v1',
            type: 'request',
            id: 9876,
            method: 'eth_sendTransaction',
          },
          location.origin,
        );
      }),
  );
  expect(rejected).toBe(true);
  expect(relay.methods).toEqual(['wc_sessionRequest']);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: '取消掃碼' })).toBeInViewport();
  await expect
    .poll(() =>
      frame.locator('#binanceW3W-qrcode-modal > div').evaluate((card) => {
        const box = card.getBoundingClientRect();
        return {
          fits: box.left >= 0 && box.right <= innerWidth,
          left: box.left,
          right: box.right,
          viewport: innerWidth,
          maxWidth: getComputedStyle(card).maxWidth,
        };
      }),
    )
    .toMatchObject({ fits: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'output/playwright/binance-qr-synthetic.png', fullPage: true });
  await page.getByRole('button', { name: '取消掃碼' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);
});
