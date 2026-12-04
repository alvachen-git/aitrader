import { expect, test, type Page } from '@playwright/test';
import { mockSigningExtension, syntheticAddress } from '../helpers/signing';
import { mockSigningRelay } from '../helpers/binance-signing-relay';

async function guardNetwork(page: Page) {
  const external: string[] = [],
    errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.text().includes('[DEBUG]'))
      errors.push(message.text());
  });
  page.on('request', (request) => {
    if (!request.url().startsWith('http://127.0.0.1:3151/') && !request.url().startsWith('data:'))
      external.push(request.url());
  });
  await page.route('https://**/*', (route) => route.abort());
  return { external, errors };
}
async function connect(page: Page, id = 'binance-injected') {
  await page.goto('/wallet-check');
  await page.getByLabel('錢包提供方').selectOption(id);
  await expect(
    page.getByRole('button', { name: '基礎簽名檢查（不下單）', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: '連接錢包', exact: true }).click();
  await expect(page.getByTestId('connected-address')).toHaveText(syntheticAddress, {
    timeout: 15000,
  });
  await page.getByRole('checkbox').check();
}
async function startCheck(page: Page) {
  await page.getByRole('button', { name: '基礎簽名檢查（不下單）', exact: true }).click();
}
const calls = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { syntheticWallet: { calls: string[] } }).syntheticWallet.calls,
  );

for (const width of [1440, 390])
  test(`extension compatibility check verifies and does not persist, ${width}px`, async ({
    page,
  }) => {
    const wire = await guardNetwork(page);
    await page.setViewportSize({ width, height: 950 });
    await mockSigningExtension(page);
    await page.goto('/wallet-check');
    expect(await calls(page)).toEqual([]);
    await connect(page);
    await startCheck(page);
    await expect(page.getByTestId('signing-result')).toContainText('基礎簽名檢查通過');
    await expect(page.getByTestId('check-chain')).toContainText('56');
    await expect(page.getByTestId('order-signing-status')).toContainText('暫不可用');
    expect(await calls(page)).toEqual([
      'eth_requestAccounts',
      'eth_chainId',
      'eth_accounts',
      'eth_chainId',
      'eth_signTypedData_v4',
      'eth_accounts',
      'eth_chainId',
    ]);
    expect(
      await page.evaluate(() => ({
        local: localStorage.length,
        session: sessionStorage.length,
        overflow: document.documentElement.scrollWidth > innerWidth,
      })),
    ).toEqual({ local: 0, session: 0, overflow: false });
    expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
    await page.screenshot({
      path: `output/playwright/${process.env.STOCKPERP_QA_LABEL ?? 's2-05-06'}-signing-${width}.png`,
      fullPage: true,
    });
    await page.reload();
    await expect(page.getByTestId('connected-address')).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
    expect(wire).toEqual({ external: [], errors: [] });
  });
for (const mode of ['reject', 'unsupported'] as const)
  test(`extension ${mode} has explicit feedback and no fallback`, async ({ page }) => {
    const wire = await guardNetwork(page);
    await mockSigningExtension(page, mode);
    await connect(page);
    await startCheck(page);
    await expect(page.getByTestId('signing-result')).toContainText(
      mode === 'reject' ? '拒絕簽名' : '未支援',
    );
    expect((await calls(page)).filter((method) => method.startsWith('eth_sign'))).toEqual([
      'eth_signTypedData_v4',
    ]);
    expect(wire).toEqual({ external: [], errors: [] });
  });
for (const change of ['cancel', 'accountsChanged', 'chainChanged', 'disconnect'] as const)
  test(`extension ${change} discards a late valid signature`, async ({ page }) => {
    const wire = await guardNetwork(page);
    await mockSigningExtension(page, 'wait');
    await connect(page);
    await startCheck(page);
    await expect(page.getByTestId('signing-result')).toContainText('等待錢包確認');
    await expect.poll(() => calls(page)).toContain('eth_signTypedData_v4');
    if (change === 'cancel') await page.getByRole('button', { name: '取消等待' }).click();
    else
      await page.evaluate((change) => {
        (
          window as unknown as { syntheticWallet: { emit(name: string, value: unknown): void } }
        ).syntheticWallet.emit(
          change,
          change === 'accountsChanged' ? ['0x' + '2'.repeat(40)] : '0x1',
        );
      }, change);
    await page.evaluate(() =>
      (window as unknown as { syntheticWallet: { approve(): void } }).syntheticWallet.approve(),
    );
    await expect(page.getByTestId('signing-result')).toContainText(
      change === 'cancel' ? '本站已取消等待' : '已改變',
    );
    await expect(page.getByTestId('signing-result')).not.toContainText('檢查通過');
    expect(wire).toEqual({ external: [], errors: [] });
  });
for (const mode of ['approve', 'reject'] as const)
  test(`Binance real SDK QR encrypted relay ${mode} signing (synthetic phone)`, async ({
    page,
  }) => {
    const wire = await guardNetwork(page);
    const relay = await mockSigningRelay(page, mode);
    await connect(page, 'binance-qr');
    await startCheck(page);
    await expect(page.getByTestId('signing-result')).toContainText(
      mode === 'approve' ? '簽名檢查通過' : '拒絕簽名',
    );
    expect(relay.methods).toEqual(['wc_sessionRequest', 'eth_signTypedData_v4']);
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
    await page.getByRole('button', { name: '斷開本站連接' }).click();
    await expect(page.locator('iframe')).toHaveCount(0);
    await expect.poll(() => relay.closed.size).toBe(relay.sockets.length);
    expect(wire).toEqual({ external: [], errors: [] });
  });
test('QR frame denies forged source, mainnet signing and transfers; narrow QR cancel tears down relay', async ({
  page,
}) => {
  const wire = await guardNetwork(page);
  const relay = await mockSigningRelay(page, 'wait', ['wait']);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/wallet-check');
  await page.getByLabel('錢包提供方').selectOption('binance-qr');
  await page.getByRole('button', { name: '連接錢包', exact: true }).click();
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('svg.rounded-\\[6px\\]')).toBeVisible({ timeout: 15000 });
  const headers = await page.request.get('/wallet/binance');
  expect(headers.headers()['content-security-policy']).toContain("frame-ancestors 'self'");
  expect(headers.headers()['content-security-policy']).not.toContain('hyperliquid');
  const rejected = await page.evaluate(async () => {
    const child = document.querySelector('iframe')!.contentWindow!;
    const request = (method: string, params?: unknown[]) =>
      new Promise<boolean>((resolve) => {
        const id = method.length + 991;
        const listener = (event: MessageEvent) => {
          if (event.source === child && event.data?.id === id) {
            window.removeEventListener('message', listener);
            resolve(event.data.error === true);
          }
        };
        window.addEventListener('message', listener);
        child.postMessage(
          { channel: 'stockperp-binance-testnet-sign-v1', type: 'request', id, method, params },
          location.origin,
        );
      });
    window.postMessage(
      {
        channel: 'stockperp-binance-testnet-sign-v1',
        type: 'event',
        event: 'accountsChanged',
        value: ['0x' + '1'.repeat(40)],
      },
      location.origin,
    );
    return [
      await request('eth_sendTransaction', [{}]),
      await request('eth_signTypedData_v4', [
        '0x' + '1'.repeat(40),
        JSON.stringify({ domain: { name: 'Exchange' }, message: { source: 'a' } }),
      ]),
    ];
  });
  expect(rejected).toEqual([true, true]);
  expect(relay.methods).toEqual(['wc_sessionRequest']);
  await expect(page.getByTestId('connected-address')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: `output/playwright/${process.env.STOCKPERP_QA_LABEL ?? 's2-05-06'}-signing-qr-390.png`,
    fullPage: true,
  });
  await page.getByRole('button', { name: '取消掃碼' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => relay.closed.size).toBe(relay.sockets.length);
  expect(wire).toEqual({ external: [], errors: [] });
});
