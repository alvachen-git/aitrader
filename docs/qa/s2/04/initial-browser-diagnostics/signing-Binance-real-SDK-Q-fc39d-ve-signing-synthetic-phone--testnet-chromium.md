# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: signing.spec.ts >> Binance real SDK QR encrypted relay approve signing (synthetic phone)
- Location: tests/e2e-testnet/signing.spec.ts:111:3

# Error details

```
Error: expect(locator).toHaveText(expected) failed

Locator: getByTestId('connected-address')
Expected: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toHaveText" getByTestId('connected-address') with timeout 5000ms
  - waiting for getByTestId('connected-address')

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
  1   | import { expect, test, type Page } from '@playwright/test';
  2   | import { mockSigningExtension, syntheticAddress } from '../helpers/signing';
  3   | import { mockSigningRelay } from '../helpers/binance-signing-relay';
  4   | 
  5   | async function guardNetwork(page: Page) {
  6   |   const external: string[] = [],
  7   |     errors: string[] = [];
  8   |   page.on('pageerror', (error) => errors.push(error.message));
  9   |   page.on('request', (request) => {
  10  |     if (!request.url().startsWith('http://127.0.0.1:3151/') && !request.url().startsWith('data:'))
  11  |       external.push(request.url());
  12  |   });
  13  |   await page.route('https://**/*', (route) => route.abort());
  14  |   return { external, errors };
  15  | }
  16  | async function connect(page: Page, id = 'binance-injected') {
  17  |   await page.goto('/wallet-check');
  18  |   await page.getByLabel('錢包提供方').selectOption(id);
  19  |   await expect(
  20  |     page.getByRole('button', { name: '簽名檢查（不下單）', exact: true }),
  21  |   ).toBeDisabled();
  22  |   await page.getByRole('button', { name: '連接錢包', exact: true }).click();
> 23  |   await expect(page.getByTestId('connected-address')).toHaveText(syntheticAddress);
      |                                                       ^ Error: expect(locator).toHaveText(expected) failed
  24  |   await page.getByRole('checkbox').check();
  25  | }
  26  | async function startCheck(page: Page) {
  27  |   await page.getByRole('button', { name: '簽名檢查（不下單）', exact: true }).click();
  28  | }
  29  | const calls = (page: Page) =>
  30  |   page.evaluate(
  31  |     () => (window as unknown as { syntheticWallet: { calls: string[] } }).syntheticWallet.calls,
  32  |   );
  33  | 
  34  | for (const width of [1440, 390])
  35  |   test(`extension compatibility check verifies and does not persist, ${width}px`, async ({
  36  |     page,
  37  |   }) => {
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
```