# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: signing.spec.ts >> QR frame denies forged source, mainnet signing and transfers; narrow QR cancel tears down relay
- Location: tests/e2e-testnet/signing.spec.ts:128:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: locator('iframe').contentFrame().locator('svg.rounded-\\[6px\\]')
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('iframe').contentFrame().locator('svg.rounded-\\[6px\\]') with timeout 5000ms
  - waiting for locator('iframe').contentFrame().locator('svg.rounded-\\[6px\\]')

```

```yaml
- main:
  - link "StockPerp.":
    - /url: /
  - text: Testnet · 錢包檢查
  - paragraph: S2-04 / WALLET CHECK
  - heading "確認錢包能否簽名" [level=1]
  - paragraph: 這次只檢查錢包的簽名功能，不需要測試幣。連接後，你可以選擇簽署一則檢查訊息。
  - paragraph: 不下單、不轉帳、不授權資產，也不收取費用。本站不會保存簽名。
  - heading "1. 選擇並連接錢包" [level=2]
  - text: 錢包提供方
  - combobox "錢包提供方":
    - option "選擇錢包" [disabled]
    - option "Binance App 手機掃碼" [selected]
  - button "連接錢包" [disabled]
  - button "斷開本站連接"
  - status: 連接狀態：connecting
  - paragraph: 擴充功能請先安裝並解鎖；手機請用幣安 App 錢包中的掃一掃。刷新頁面後需要重新連接。
  - heading "2. 檢查簽名" [level=2]
  - paragraph:
    - text: 錢包會顯示
    - strong: StockPerp Wallet Check
    - text: ，訊息包含本站網址、你的地址，以及「Wallet compatibility check only. No order or asset authorization.」。請核對後再決定是否確認。
  - paragraph: 簽名鏈標識是 1337，用來檢查與後續訂單簽名相同的 EIP-712 鏈標識相容性。本站不會自動切換錢包網路；若錢包拒絕，請回報錯誤文字。
  - checkbox "我了解這只是一則簽名檢查訊息" [disabled]
  - text: 我了解這只是一則簽名檢查訊息
  - button "簽名檢查（不下單）" [disabled]
  - text: 此頁不連接交易所帳戶或提交交易。訂單執行與實際交易驗收在後續階段完成。
- alert
- dialog "Binance Wallet 掃碼連接":
  - paragraph: 使用幣安 App 錢包掃碼 · 僅讀取地址
  - button "取消掃碼"
  - iframe
```

# Test source

```ts
  38  |     const wire = await guardNetwork(page);
  39  |     await page.setViewportSize({ width, height: 950 });
  40  |     await mockSigningExtension(page);
  41  |     await page.goto('/wallet-check');
  42  |     expect(await calls(page)).toEqual([]);
  43  |     await connect(page);
  44  |     await startCheck(page);
  45  |     await expect(page.getByTestId('signing-result')).toContainText('簽名檢查通過');
  46  |     expect(await calls(page)).toEqual([
  47  |       'eth_requestAccounts',
  48  |       'eth_chainId',
  49  |       'eth_accounts',
  50  |       'eth_chainId',
  51  |       'eth_signTypedData_v4',
  52  |       'eth_accounts',
  53  |       'eth_chainId',
  54  |     ]);
  55  |     expect(
  56  |       await page.evaluate(() => ({
  57  |         local: localStorage.length,
  58  |         session: sessionStorage.length,
  59  |         overflow: document.documentElement.scrollWidth > innerWidth,
  60  |       })),
  61  |     ).toEqual({ local: 0, session: 0, overflow: false });
  62  |     expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
  63  |     await page.screenshot({ path: `output/playwright/s2-04-signing-${width}.png`, fullPage: true });
  64  |     await page.reload();
  65  |     await expect(page.getByTestId('connected-address')).toHaveCount(0);
  66  |     expect(await calls(page)).toEqual([]);
  67  |     expect(wire).toEqual({ external: [], errors: [] });
  68  |   });
  69  | for (const mode of ['reject', 'unsupported'] as const)
  70  |   test(`extension ${mode} has explicit feedback and no fallback`, async ({ page }) => {
  71  |     const wire = await guardNetwork(page);
  72  |     await mockSigningExtension(page, mode);
  73  |     await connect(page);
  74  |     await startCheck(page);
  75  |     await expect(page.getByTestId('signing-result')).toContainText(
  76  |       mode === 'reject' ? '拒絕簽名' : '未支援',
  77  |     );
  78  |     expect((await calls(page)).filter((method) => method.startsWith('eth_sign'))).toEqual([
  79  |       'eth_signTypedData_v4',
  80  |     ]);
  81  |     expect(wire).toEqual({ external: [], errors: [] });
  82  |   });
  83  | for (const change of ['cancel', 'accountsChanged', 'chainChanged', 'disconnect'] as const)
  84  |   test(`extension ${change} discards a late valid signature`, async ({ page }) => {
  85  |     const wire = await guardNetwork(page);
  86  |     await mockSigningExtension(page, 'wait');
  87  |     await connect(page);
  88  |     await startCheck(page);
  89  |     await expect(page.getByTestId('signing-result')).toContainText('等待錢包確認');
  90  |     await expect.poll(() => calls(page)).toContain('eth_signTypedData_v4');
  91  |     if (change === 'cancel') await page.getByRole('button', { name: '取消等待' }).click();
  92  |     else
  93  |       await page.evaluate((change) => {
  94  |         (
  95  |           window as unknown as { syntheticWallet: { emit(name: string, value: unknown): void } }
  96  |         ).syntheticWallet.emit(
  97  |           change,
  98  |           change === 'accountsChanged' ? ['0x' + '2'.repeat(40)] : '0x1',
  99  |         );
  100 |       }, change);
  101 |     await page.evaluate(() =>
  102 |       (window as unknown as { syntheticWallet: { approve(): void } }).syntheticWallet.approve(),
  103 |     );
  104 |     await expect(page.getByTestId('signing-result')).toContainText(
  105 |       change === 'cancel' ? '本站已取消等待' : '已改變',
  106 |     );
  107 |     await expect(page.getByTestId('signing-result')).not.toContainText('檢查通過');
  108 |     expect(wire).toEqual({ external: [], errors: [] });
  109 |   });
  110 | for (const mode of ['approve', 'reject'] as const)
  111 |   test(`Binance real SDK QR encrypted relay ${mode} signing (synthetic phone)`, async ({
  112 |     page,
  113 |   }) => {
  114 |     const wire = await guardNetwork(page);
  115 |     const relay = await mockSigningRelay(page, mode);
  116 |     await connect(page, 'binance-qr');
  117 |     await startCheck(page);
  118 |     await expect(page.getByTestId('signing-result')).toContainText(
  119 |       mode === 'approve' ? '簽名檢查通過' : '拒絕簽名',
  120 |     );
  121 |     expect(relay.methods).toEqual(['wc_sessionRequest', 'eth_signTypedData_v4']);
  122 |     expect(await page.evaluate(() => localStorage.length)).toBe(0);
  123 |     await page.getByRole('button', { name: '斷開本站連接' }).click();
  124 |     await expect(page.locator('iframe')).toHaveCount(0);
  125 |     await expect.poll(() => relay.closed.size).toBe(relay.sockets.length);
  126 |     expect(wire).toEqual({ external: [], errors: [] });
  127 |   });
  128 | test('QR frame denies forged source, mainnet signing and transfers; narrow QR cancel tears down relay', async ({
  129 |   page,
  130 | }) => {
  131 |   const wire = await guardNetwork(page);
  132 |   const relay = await mockSigningRelay(page, 'wait', ['wait']);
  133 |   await page.setViewportSize({ width: 390, height: 844 });
  134 |   await page.goto('/wallet-check');
  135 |   await page.getByLabel('錢包提供方').selectOption('binance-qr');
  136 |   await page.getByRole('button', { name: '連接錢包', exact: true }).click();
  137 |   const frame = page.frameLocator('iframe');
> 138 |   await expect(frame.locator('svg.rounded-\\[6px\\]')).toBeVisible();
      |                                                        ^ Error: expect(locator).toBeVisible() failed
  139 |   const headers = await page.request.get('/wallet/binance');
  140 |   expect(headers.headers()['content-security-policy']).toContain("frame-ancestors 'self'");
  141 |   expect(headers.headers()['content-security-policy']).not.toContain('hyperliquid');
  142 |   const rejected = await page.evaluate(async () => {
  143 |     const child = document.querySelector('iframe')!.contentWindow!;
  144 |     const request = (method: string, params?: unknown[]) =>
  145 |       new Promise<boolean>((resolve) => {
  146 |         const id = method.length + 991;
  147 |         const listener = (event: MessageEvent) => {
  148 |           if (event.source === child && event.data?.id === id) {
  149 |             window.removeEventListener('message', listener);
  150 |             resolve(event.data.error === true);
  151 |           }
  152 |         };
  153 |         window.addEventListener('message', listener);
  154 |         child.postMessage(
  155 |           { channel: 'stockperp-binance-testnet-sign-v1', type: 'request', id, method, params },
  156 |           location.origin,
  157 |         );
  158 |       });
  159 |     window.postMessage(
  160 |       {
  161 |         channel: 'stockperp-binance-testnet-sign-v1',
  162 |         type: 'event',
  163 |         event: 'accountsChanged',
  164 |         value: ['0x' + '1'.repeat(40)],
  165 |       },
  166 |       location.origin,
  167 |     );
  168 |     return [
  169 |       await request('eth_sendTransaction', [{}]),
  170 |       await request('eth_signTypedData_v4', [
  171 |         '0x' + '1'.repeat(40),
  172 |         JSON.stringify({ domain: { name: 'Exchange' }, message: { source: 'a' } }),
  173 |       ]),
  174 |     ];
  175 |   });
  176 |   expect(rejected).toEqual([true, true]);
  177 |   expect(relay.methods).toEqual(['wc_sessionRequest']);
  178 |   await expect(page.getByTestId('connected-address')).toHaveCount(0);
  179 |   expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  180 |   await page.screenshot({ path: 'output/playwright/s2-04-signing-qr-390.png', fullPage: true });
  181 |   await page.getByRole('button', { name: '取消掃碼' }).click();
  182 |   await expect(page.locator('iframe')).toHaveCount(0);
  183 |   await expect.poll(() => relay.closed.size).toBe(relay.sockets.length);
  184 |   expect(wire).toEqual({ external: [], errors: [] });
  185 | });
  186 | 
```