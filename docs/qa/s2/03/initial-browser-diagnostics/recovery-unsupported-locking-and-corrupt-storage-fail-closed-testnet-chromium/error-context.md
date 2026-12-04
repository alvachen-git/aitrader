# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: recovery.spec.ts >> unsupported locking and corrupt storage fail closed
- Location: tests/e2e-testnet/recovery.spec.ts:119:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('alert')
Expected: visible
Error: strict mode violation: getByRole('alert') resolved to 2 elements:
    1) <p role="alert" class="notice">無法讀取本地儲存；新增意圖已停用。</p> aka getByText('無法讀取本地儲存；新增意圖已停用。')
    2) <div role="alert" aria-live="assertive" id="__next-route-announcer__"></div> aka locator('[id="__next-route-announcer__"]')

Call log:
  - Expect "toBeVisible" getByRole('alert') with timeout 5000ms
  - waiting for getByRole('alert')

```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - main [ref=e2]:
    - generic [ref=e3]:
      - strong [ref=e4]: StockPerp.
      - generic [ref=e5]: Testnet · 本地演練
    - generic [ref=e6]:
      - paragraph [ref=e7]: S2-03 / 恢復驗證
      - heading "未知結果，保留再核對。" [level=1] [ref=e8]
      - paragraph [ref=e9]: 此頁只使用合成帳戶和模擬回應，不連接錢包、不查詢個人帳戶、不發送訂單。資料保存在獨立的演練資料庫。
      - link "返回公開行情與草稿" [ref=e10] [cursor=pointer]:
        - /url: /
    - generic [ref=e11]:
      - generic [ref=e12]:
        - generic [ref=e13]:
          - text: 演練帳戶
          - combobox "演練帳戶" [ref=e14] [cursor=pointer]:
            - option "合成帳戶 A" [selected]
            - option "合成帳戶 B"
        - button "重新讀取本地記錄" [ref=e15] [cursor=pointer]
      - paragraph [ref=e16]:
        - text: nonce 高水位：
        - strong [ref=e17]: "0"
        - text: · 待處理意圖：
        - strong [ref=e18]: "0"
      - paragraph [ref=e19]: 先保存意圖與 nonce，再記錄可能已發送。存在本地待處理或未知意圖時，禁止新增訂單；刷新、切帳戶和查無訂單都不會自動重發或刪除記錄。
      - button "建立本地演練意圖" [disabled] [ref=e20]
      - generic [ref=e21]:
        - text: 恢復情境
        - combobox "恢復情境" [ref=e22] [cursor=pointer]:
          - option "查無訂單（unknownOid）" [selected]
          - option "已掛單"
          - option "部分成交 + 重複成交資料"
          - option "全部成交"
          - option "部分成交後取消"
          - option "查詢逾時"
          - option "狀態與委託來源衝突"
      - alert [ref=e23]: 無法讀取本地儲存；新增意圖已停用。
    - region "意圖記錄" [ref=e24]:
      - heading "本地意圖記錄" [level=2] [ref=e25]
    - generic [ref=e26]: 演練紀錄不代表交易所訂單。實際錢包簽名與交易執行仍待後續工作包接入。
  - alert [ref=e27]
```

# Test source

```ts
  24  |   page.on('pageerror', (e) => errors.push(e.message));
  25  |   await page.route('https://**/*', async (route) => {
  26  |     external.push(route.request().url());
  27  |     await route.abort();
  28  |   });
  29  |   await enter(page);
  30  |   await create(page);
  31  |   const id = await page.getByTestId('intent-id').textContent(),
  32  |     nonce = await page.getByTestId('intent-nonce').textContent();
  33  |   await dispatch(page);
  34  |   await page.reload();
  35  |   await expect(page.getByTestId('intent-id')).toHaveText(id!);
  36  |   await expect(page.getByTestId('intent-nonce')).toHaveText(nonce!);
  37  |   await recover(page, 'absent');
  38  |   await expect(page.getByText('UNKNOWN_OID_NOT_PROOF', { exact: true })).toBeVisible();
  39  |   await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeDisabled();
  40  |   await recover(page, 'failure');
  41  |   await expect(page.getByText('RECOVERY_QUERY_FAILED', { exact: true })).toBeVisible();
  42  |   await recover(page, 'partial');
  43  |   await expect(page.getByTestId('intent-phase')).toHaveAttribute('data-phase', 'partially_filled');
  44  |   await expect(page.getByTestId('filled-size')).toHaveText('0.25 / 1');
  45  |   await expect(page.getByTestId('fill-count')).toHaveText('1');
  46  |   await recover(page, 'partial');
  47  |   await expect(page.getByTestId('fill-count')).toHaveText('1');
  48  |   await recover(page, 'canceled');
  49  |   await expect(page.getByTestId('intent-phase')).toHaveAttribute('data-phase', 'canceled');
  50  |   await expect(page.getByTestId('filled-size')).toHaveText('0.25 / 1');
  51  |   await page.reload();
  52  |   await expect(page.getByTestId('intent-phase')).toHaveAttribute('data-phase', 'canceled');
  53  |   expect(external).toEqual([]);
  54  |   expect(errors).toEqual([]);
  55  |   const databases = await page.evaluate(() => indexedDB.databases());
  56  |   expect(databases.map((d) => d.name)).toEqual(['stockperp-testnet-simulation-v1']);
  57  | });
  58  | test('two tabs serialize reservations; a consumed nonce is never reused in the same millisecond', async ({
  59  |   context,
  60  |   page,
  61  | }) => {
  62  |   await context.addInitScript(() => {
  63  |     Date.now = () => 1800000000000;
  64  |   });
  65  |   const other = await context.newPage();
  66  |   await enter(page);
  67  |   await enter(other);
  68  |   await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeEnabled();
  69  |   await expect(other.getByRole('button', { name: '建立本地演練意圖' })).toBeEnabled();
  70  |   await Promise.all([
  71  |     page.getByRole('button', { name: '建立本地演練意圖' }).click(),
  72  |     other.getByRole('button', { name: '建立本地演練意圖' }).click(),
  73  |   ]);
  74  |   await page.getByRole('button', { name: '重新讀取本地記錄' }).click();
  75  |   await other.getByRole('button', { name: '重新讀取本地記錄' }).click();
  76  |   await expect(page.getByTestId('intent-card')).toHaveCount(1);
  77  |   await expect(other.getByTestId('intent-card')).toHaveCount(1);
  78  |   const first = await page.getByTestId('intent-nonce').textContent();
  79  |   await page.getByRole('button', { name: '放棄未發送意圖' }).click();
  80  |   await expect(page.getByTestId('intent-phase')).toHaveAttribute('data-phase', 'abandoned');
  81  |   await other.getByRole('button', { name: '重新讀取本地記錄' }).click();
  82  |   await other.getByRole('button', { name: '建立本地演練意圖' }).click();
  83  |   await expect(other.getByTestId('intent-card')).toHaveCount(2);
  84  |   expect(Number(await other.getByTestId('intent-nonce').first().textContent())).toBe(
  85  |     Number(first) + 1,
  86  |   );
  87  |   await page.reload();
  88  |   await expect(page.getByTestId('intent-card')).toHaveCount(2);
  89  | });
  90  | test('switching synthetic accounts hides old intents without deleting them', async ({ page }) => {
  91  |   await enter(page);
  92  |   await create(page);
  93  |   const id = await page.getByTestId('intent-id').textContent();
  94  |   await dispatch(page);
  95  |   await page.getByLabel('演練帳戶').selectOption('b');
  96  |   await expect(page.getByTestId('intent-card')).toHaveCount(0);
  97  |   await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeEnabled();
  98  |   await page.getByLabel('演練帳戶').selectOption('a');
  99  |   await expect(page.getByTestId('intent-id')).toHaveText(id!);
  100 |   await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeDisabled();
  101 | });
  102 | test('transaction failure is visible and cannot return a usable intent or consume a nonce', async ({
  103 |   page,
  104 | }) => {
  105 |   await enter(page);
  106 |   await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeEnabled();
  107 |   await page.evaluate(() => {
  108 |     IDBObjectStore.prototype.put = function () {
  109 |       throw new DOMException('Simulated quota', 'QuotaExceededError');
  110 |     };
  111 |   });
  112 |   await page.getByRole('button', { name: '建立本地演練意圖' }).click();
  113 |   await expect(page.getByRole('alert')).toBeVisible();
  114 |   await expect(page.getByTestId('intent-card')).toHaveCount(0);
  115 |   await page.reload();
  116 |   await expect(page.getByTestId('nonce-high-water')).toHaveText('0');
  117 |   await create(page);
  118 | });
  119 | test('unsupported locking and corrupt storage fail closed', async ({ page }) => {
  120 |   await page.addInitScript(() => {
  121 |     Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
  122 |   });
  123 |   await enter(page);
> 124 |   await expect(page.getByRole('alert')).toBeVisible();
      |                                         ^ Error: expect(locator).toBeVisible() failed
  125 |   await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeDisabled();
  126 | });
  127 | test('corrupt version and disallowed persisted fields are not reset to a fresh nonce', async ({
  128 |   page,
  129 | }) => {
  130 |   await enter(page);
  131 |   await create(page);
  132 |   await page.evaluate(async () => {
  133 |     await new Promise<void>((resolve, reject) => {
  134 |       const r = indexedDB.open('stockperp-testnet-simulation-v1', 1);
  135 |       r.onsuccess = () => {
  136 |         const db = r.result,
  137 |           t = db.transaction('signers', 'readwrite'),
  138 |           s = t.objectStore('signers'),
  139 |           q = s.openCursor();
  140 |         q.onsuccess = () => {
  141 |           const c = q.result;
  142 |           if (c) c.update({ ...c.value, version: 999, signature: 'not-a-real-signature' });
  143 |         };
  144 |         t.oncomplete = () => {
  145 |           db.close();
  146 |           resolve();
  147 |         };
  148 |         t.onabort = () => reject(t.error);
  149 |       };
  150 |     });
  151 |   });
  152 |   await page.reload();
  153 |   await expect(page.getByRole('alert')).toBeVisible();
  154 |   await expect(page.getByRole('button', { name: '建立本地演練意圖' })).toBeDisabled();
  155 | });
  156 | for (const width of [1440, 390])
  157 |   test(`recovery lab visible without overflow at ${width}px`, async ({ page }) => {
  158 |     await page.setViewportSize({ width, height: 900 });
  159 |     await enter(page);
  160 |     await create(page);
  161 |     await dispatch(page);
  162 |     await recover(page, 'partial');
  163 |     await expect(page.getByTestId('intent-phase')).toHaveAttribute(
  164 |       'data-phase',
  165 |       'partially_filled',
  166 |     );
  167 |     expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
  168 |       true,
  169 |     );
  170 |     await page.screenshot({
  171 |       path: `output/playwright/s2-03-recovery-${width}.png`,
  172 |       fullPage: true,
  173 |     });
  174 |   });
  175 | 
```