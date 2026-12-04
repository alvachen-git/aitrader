import { selectMarket } from '../helpers/market-selector';
import { expect, test, type Page } from '@playwright/test';
import { mockSigningExtension, syntheticAddress } from '../helpers/signing';
import { tradingNetwork } from '../helpers/trading';
type Wire = Awaited<ReturnType<typeof tradingNetwork>>;
async function connect(page: Page) {
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  await expect(page.getByTestId('execution-live')).toContainText('LIVE', { timeout: 15000 });
}
async function openOrder(page: Page, coin = 'BTC') {
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  if (coin !== 'BTC') await selectMarket(page, coin);
  await page.getByLabel('Limit price', { exact: true }).fill(coin === 'BTC' ? '59000' : '190');
  await page.getByLabel('Size', { exact: true }).fill(coin === 'BTC' ? '0.0004' : '0.1');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await expect(page.getByTestId('journal-row')).toContainText('掛單中');
}
function push(wire: Wire, frame: unknown) {
  wire.sockets.at(-1)!.send(JSON.stringify(frame));
}
function pushOrder(wire: Wire, oid = wire.oid) {
  push(wire, { channel: 'orderUpdates', data: [wire.statuses.get(oid)] });
}
function fillOrder(wire: Wire, size: number, fee: string, tid: number) {
  const record = wire.statuses.get(wire.oid)!;
  const o = record.order;
  o.sz = String(Math.max(0, Number(o.sz) - size));
  record.status = Number(o.sz) === 0 ? 'filled' : 'open';
  record.statusTimestamp = Date.now();
  wire.position += size;
  wire.positionCoin = o.coin;
  if (record.status === 'filled') wire.orders = wire.orders.filter((r) => r.oid !== o.oid);
  const fill = {
    coin: o.coin,
    px: o.limitPx,
    sz: String(size),
    side: o.side,
    time: Date.now(),
    startPosition: '0',
    dir: 'Open Long',
    closedPnl: '0',
    hash: 'synthetic',
    oid: o.oid,
    crossed: true,
    fee,
    tid,
    feeToken: 'USDC',
  };
  wire.fills.push(fill);
  return fill;
}
async function waitFilled(page: Page) {
  await expect(page.getByTestId('journal-row')).toContainText(/ · 已成交 · /, { timeout: 12000 });
}

for (const width of [1440, 390])
  test(`push updates partial/full fills and exact fees once, ignoring duplicate/out-of-order evidence ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 950 });
    const wire = await tradingNetwork(page);
    await mockSigningExtension(page);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await connect(page);
    await openOrder(page);
    const old = JSON.parse(JSON.stringify(wire.statuses.get(wire.oid)));
    const first = fillOrder(wire, 0.0002, '0.001', 101);
    push(wire, { channel: 'userFills', data: { user: syntheticAddress, fills: [first, first] } });
    pushOrder(wire);
    await expect(page.getByTestId('journal-row')).toContainText('0.0002 / 0.0004', {
      timeout: 12000,
    });
    await expect(page.getByTestId('recorded-fees')).toContainText('0.001 USDC · 1');
    const second = fillOrder(wire, 0.0002, '-0.0002', 102);
    wire.fills.push(first); // REST replay also has a duplicate; the ledger must deduplicate it.
    push(wire, {
      channel: 'userFills',
      data: { user: syntheticAddress, isSnapshot: true, fills: [first, second] },
    });
    push(wire, { channel: 'orderUpdates', data: [old] });
    await waitFilled(page);
    await expect(page.getByTestId('recorded-fees')).toContainText('0.0008 USDC · 2');
    await expect(page.getByTestId('trade-position')).toContainText('0.0004');
    expect(wire.writes).toEqual(['approveAgent', 'order']);
    expect(wire.forbidden).toEqual([]);
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `output/playwright/s2-realtime-fills-${width}.png`,
      fullPage: true,
    });
  });

test('XYZ fill push updates the selected stock and keeps native/stock identities separate', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await openOrder(page, 'xyz:NVDA');
  fillOrder(wire, 0.1, '0.002', 201);
  pushOrder(wire);
  await waitFilled(page);
  await expect(page.getByTestId('trade-position')).toContainText('xyz:NVDA');
  await selectMarket(page, 'BTC');
  await expect(page.getByTestId('trade-position')).toHaveCount(0);
  pushOrder(wire);
  await expect(page.getByTestId('execution-live')).toContainText('LIVE', { timeout: 75_000 });
  await expect(page.getByTestId('trade-position')).toHaveCount(0);
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});

test('reconnect fills the gap after a disconnect without reapproval or resending', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await openOrder(page);
  const count = wire.sockets.length;
  wire.sockets.at(-1)!.close();
  fillOrder(wire, 0.0004, '0.001', 301); // No event delivered while disconnected.
  await waitFilled(page);
  await expect(page.getByTestId('execution-live')).toContainText('LIVE', { timeout: 12000 });
  expect(wire.sockets.length).toBeGreaterThan(count);
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});

test('rate limiting preserves unknown status then resumes from REST evidence on the next notification', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await openOrder(page);
  wire.failRecovery = true;
  pushOrder(wire);
  await expect(page.getByTestId('journal-row')).toContainText('結果未知', { timeout: 12000 });
  await expect(page.getByTestId('execution-live')).toContainText('同步降級');
  wire.failRecovery = false;
  fillOrder(wire, 0.0004, '0.001', 401);
  pushOrder(wire);
  await waitFilled(page);
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});

test('lost cancel response is resolved automatically by an order update, with one cancel POST', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await openOrder(page);
  wire.loseCancelResponse = true;
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await expect(page.getByTestId('trade-error')).toContainText('撤單結果未知');
  pushOrder(wire);
  await expect(page.getByTestId('journal-row')).toContainText('已取消', { timeout: 12000 });
  await expect(page.getByTestId('trade-error')).toHaveCount(0, { timeout: 12000 });
  expect(wire.writes).toEqual(['approveAgent', 'order', 'cancel']);
});

test('an order missing from open orders stays unknown until a terminal status or fill is verified', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await openOrder(page);
  const old = wire.statuses.get(wire.oid)!;
  wire.orders = [];
  wire.statuses.clear();
  push(wire, { channel: 'orderUpdates', data: [{ ...old, status: 'filled' }] });
  await expect(page.getByTestId('journal-row')).toContainText('結果未知', { timeout: 12000 });
  await expect(page.getByTestId('journal-row')).toContainText('0 / 0.0004');
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});

test('periodic reconciliation finds a silent fill without a push message', async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await openOrder(page);
  fillOrder(wire, 0.0004, '0.001', 501);
  await page.clock.fastForward(31_000);
  await page.clock.resume();
  // Retain real read budgets: the rolling minute may defer the background-only reconciliation.
  await expect(page.getByTestId('journal-row')).toContainText(/ · 已成交 · /, { timeout: 75_000 });
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});

test('wallet change clears the old account and late push messages cannot restore its orders', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await openOrder(page);
  await page.evaluate(() =>
    (
      window as unknown as { syntheticWallet: { emit(n: string, v: unknown): void } }
    ).syntheticWallet.emit('accountsChanged', ['0x' + 'b'.repeat(40)]),
  );
  await expect(page.getByTestId('journal-row')).toHaveCount(0);
  await expect(page.getByTestId('execution-live')).toHaveCount(0);
  pushOrder(wire);
  await expect(page.getByTestId('journal-row')).toHaveCount(0);
  expect(wire.writes).toEqual(['approveAgent', 'order']);
});

test('external order notifications refresh the exchange order list without creating local intents', async ({
  page,
}) => {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  const order = {
    coin: 'BTC',
    side: 'B' as const,
    limitPx: '59000',
    sz: '0.0002',
    origSz: '0.0002',
    oid: 9876,
    timestamp: Date.now(),
    cloid: '0x' + 'c'.repeat(32),
    reduceOnly: false,
  };
  wire.orders.push(order);
  wire.statuses.set(order.oid, { order, status: 'open', statusTimestamp: Date.now() });
  pushOrder(wire, order.oid);
  await expect(page.getByRole('button', { name: '撤銷此單', exact: true })).toBeVisible({
    timeout: 12000,
  });
  await expect(page.getByTestId('journal-row')).toHaveCount(0);
  expect(wire.writes).toEqual([]);
});

test('a burst affecting several local orders drains fairly without duplicate writes', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await connect(page);
  await openOrder(page);
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
    await expect(page.getByTestId('trade-preview')).toBeVisible();
    await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
    await expect(page.getByTestId('journal-row')).toHaveCount(i + 2);
  }
  const ids = [...wire.statuses.keys()];
  for (const id of ids) {
    wire.oid = id;
    fillOrder(wire, 0.0004, '0.001', id);
  }
  push(wire, { channel: 'orderUpdates', data: [...wire.statuses.values()] });
  await expect
    .poll(
      async () =>
        (await page.getByTestId('journal-row').allTextContents()).filter((s) =>
          / · 已成交 · /.test(s),
        ).length,
      { timeout: 95_000 },
    )
    .toBe(3);
  await expect(page.getByTestId('execution-live')).toContainText('LIVE', { timeout: 15_000 });
  expect(wire.writes).toEqual(['approveAgent', 'order', 'order', 'order']);
});

test('CSP keeps mainnet sockets blocked and execution subscriptions unavailable on read-only routes', async ({
  page,
}) => {
  // Use the native WebSocket here: Playwright's routeWebSocket shim bypasses browser CSP.
  const opened: string[] = [];
  page.on('websocket', (socket) => opened.push(socket.url()));
  for (const [route, url] of [
    ['/trade', 'wss://api.hyperliquid.xyz/ws'],
    ['/wallet-check', 'wss://api.hyperliquid-testnet.xyz/ws'],
  ]) {
    await page.goto(route!);
    const violation = await page.evaluate(
      (target) =>
        new Promise<string>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('CSP violation was not observed')),
            3000,
          );
          const listener = (event: SecurityPolicyViolationEvent) => {
            clearTimeout(timeout);
            window.removeEventListener('securitypolicyviolation', listener);
            resolve(event.blockedURI);
          };
          window.addEventListener('securitypolicyviolation', listener);
          const socket = new WebSocket(target!);
          socket.onerror = () => socket.close();
        }),
      url,
    );
    expect(violation).toContain(new URL(url!).hostname);
  }
  expect(opened).toEqual([]);
});
