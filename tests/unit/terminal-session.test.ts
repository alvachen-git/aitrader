import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TerminalSession } from '../../packages/hyperliquid-adapter/src/terminal';
import { S1ReadScheduler } from '../../packages/hyperliquid-adapter/src/s1-reader';
import { fakeReader, fakeSockets, flush, deferred, NOW, snapshot, rawFor } from '../helpers/quotes';
import { accountReader, accountSockets, fixture } from '../helpers/accounts';
import { cumulativeDepth } from '../../packages/domain/src/quotes';
let sessions: TerminalSession[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  for (const s of sessions) s.dispose();
  sessions = [];
  vi.useRealTimers();
});
function setup() {
  const scheduler = new S1ReadScheduler(),
    reader = fakeReader(),
    accounts = accountReader(),
    sockets = fakeSockets(),
    accountWire = accountSockets();
  vi.spyOn(scheduler.public, 'request').mockImplementation(reader.request);
  vi.spyOn(scheduler.account, 'request').mockImplementation(accounts.request);
  const terminal = new TerminalSession({
    scheduler,
    quoteSocketFactory: sockets.factory,
    accountSocketFactory: accountWire.factory,
  });
  sessions.push(terminal);
  const provider = {
    request: vi.fn(async ({ method }: { method: string }) =>
      method === 'eth_chainId' ? '0x1' : [fixture.user],
    ),
    on: vi.fn(),
    removeListener: vi.fn(),
  };
  return { terminal, reader, accounts, sockets, accountWire, provider };
}
it('resolves routes through discovered identity, clears current quotes on unknown routes, and never queries a fabricated coin', async () => {
  const { terminal, reader } = setup();
  terminal.selectRoute({ dex: 'other', symbol: 'NVDA' });
  terminal.start(new EventTarget());
  await flush();
  expect(terminal.getSnapshot().market).toBeNull();
  expect(terminal.getSnapshot().quote).toBeNull();
  expect(reader.request.mock.calls.map(([r]) => r.type)).toEqual([
    'perpDexs',
    'spotMeta',
    'metaAndAssetCtxs',
  ]);
  terminal.selectRoute({ dex: 'xyz', symbol: 'TSLA' });
  await flush();
  expect(terminal.getSnapshot().market?.assetId).toBe(120002);
  expect(terminal.getSnapshot().quote?.selection?.coin).toBe('xyz:TSLA');
  terminal.selectRoute({ dex: 'xyz', symbol: 'NONEXISTENT' });
  expect(terminal.getSnapshot().quote).toBeNull();
});
it('keeps wallet and account scope when a market disappears, and clears connected data on disconnect', async () => {
  const { terminal, provider } = setup();
  terminal.start(new EventTarget(), provider);
  await flush();
  await terminal.wallet.connect('legacy-0');
  await flush();
  expect(terminal.getSnapshot().account.address).toBe(fixture.user);
  terminal.selectRoute({ dex: 'xyz', symbol: 'MISSING' });
  expect(terminal.getSnapshot().account.sources.xyz.data?.positions.length).toBeGreaterThan(0);
  terminal.wallet.disconnect();
  expect(terminal.getSnapshot().account.address).toBeNull();
  expect(terminal.getSnapshot().account.sources.xyz.data).toBeNull();
});
it('co-owns both socket lifecycles across 20 market/interval switches, hidden-tab resume and dispose', async () => {
  const { terminal, sockets, accountWire, provider } = setup();
  terminal.start(new EventTarget(), provider);
  await flush();
  await terminal.wallet.connect('legacy-0');
  await flush();
  for (let i = 0; i < 20; i++) {
    terminal.selectRoute({ dex: 'xyz', symbol: i % 2 ? 'NVDA' : 'TSLA' }, i % 2 ? '1m' : '15m');
    await flush();
  }
  expect(sockets.sockets.filter((s) => !s.closed).length).toBeLessThanOrEqual(1);
  expect(accountWire.wires.filter((s) => !s.closed).length).toBeLessThanOrEqual(1);
  await terminal.setVisible(false);
  expect(sockets.sockets.every((s) => s.closed)).toBe(true);
  expect(accountWire.wires.every((s) => s.closed)).toBe(true);
  provider.request.mockImplementation(async ({ method }) =>
    method === 'eth_chainId' ? '0x1' : [fixture.otherUser],
  );
  await terminal.setVisible(true);
  await flush();
  expect(terminal.getSnapshot().account.address).toBe(fixture.otherUser);
  terminal.dispose();
  expect(vi.getTimerCount()).toBe(0);
  expect(sockets.sockets.every((s) => s.closed)).toBe(true);
  expect(accountWire.wires.every((s) => s.closed)).toBe(true);
});
it('ignores metadata completing after disposal', async () => {
  const { terminal, reader } = setup(),
    late = deferred<ReturnType<typeof snapshot>>();
  reader.request.mockReturnValueOnce(late.promise);
  terminal.start(new EventTarget());
  terminal.dispose();
  late.resolve(snapshot({ type: 'perpDexs' }, rawFor({ type: 'perpDexs' })));
  await flush();
  expect(terminal.getSnapshot().market).toBeNull();
});
it('calculates displayed cumulative depth with decimal precision', () => {
  expect(
    cumulativeDepth([
      { px: '10', sz: '0.1', n: 1 },
      { px: '9', sz: '0.2', n: 1 },
    ]).map((r) => r.totalSz),
  ).toEqual(['0.1', '0.3']);
});
