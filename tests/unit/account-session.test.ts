import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSession } from '../../packages/hyperliquid-adapter/src/account/session';
import {
  accountReader,
  accountSockets,
  accountSnapshot,
  accountRaw,
  fixture,
} from '../helpers/accounts';
import { deferred, flush, NOW } from '../helpers/quotes';
import type { AccountSnapshot } from '../../packages/hyperliquid-adapter/src/account/reader';
let sessions: AccountSession[] = [];
function setup(mode = 'disabled', pollMs = 30_000) {
  const reader = accountReader(mode),
    sockets = accountSockets();
  const session = new AccountSession({
    reader,
    socketFactory: sockets.factory,
    random: () => 0.5,
    pollMs,
  });
  sessions.push(session);
  return { session, reader, ...sockets };
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  for (const s of sessions) s.dispose();
  sessions = [];
  vi.useRealTimers();
});
describe('account generations and source recovery', () => {
  it('clears prior-mode balances before loading the new mode baseline', async () => {
    const { session, reader, latest } = setup('unifiedAccount');
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    const wait = deferred<AccountSnapshot>();
    reader.request.mockImplementation(async (request) =>
      request.type === 'userAbstraction' ? accountSnapshot(request, 'disabled') : wait.promise,
    );
    session.refresh();
    await flush();
    expect(session.getSnapshot().effectiveMode).toBe('standard');
    expect(session.getSnapshot().sources.xyz.data).toBe(null);
    expect(session.getSnapshot().sources.spot.data).toBe(null);
    session.setAccount(null);
    wait.resolve(accountSnapshot({ type: 'spotClearinghouseState', user: fixture.user }));
    await flush();
  });
  it('marks invalid rows partial while retaining successful positions', async () => {
    const { session, latest } = setup();
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    latest().emit('clearinghouseState', {
      user: fixture.user,
      dex: 'xyz',
      clearinghouseState: {
        ...fixture.xyz,
        time: Date.now(),
        assetPositions: [
          ...fixture.xyz.assetPositions,
          { type: 'oneWay', position: { coin: 'xyz:TSLA', szi: 'NaN' } },
        ],
      },
    });
    expect(session.getSnapshot().sources.xyz.health).toBe('partial');
    expect(session.getSnapshot().connection).toBe('DEGRADED');
    expect(session.getSnapshot().sources.xyz.data?.positions).toHaveLength(2);
  });
  it('rejects older account source times and ignores cancelled-generation recovery', async () => {
    const { session, latest } = setup();
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    latest().emit('clearinghouseState', {
      user: fixture.user,
      dex: 'xyz',
      clearinghouseState: { ...fixture.xyz, time: Date.now() - 1000, assetPositions: [] },
    });
    expect(session.getSnapshot().sources.xyz.data?.positions).toHaveLength(1);
    latest().handlers.close();
    session.setAccount(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.getSnapshot().connection).toBe('DISCONNECTED');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does no I/O until an account is explicitly connected', () => {
    const { session, reader, wires } = setup();
    expect(reader.request).not.toHaveBeenCalled();
    expect(wires).toHaveLength(0);
    expect(session.getSnapshot().address).toBe(null);
  });
  it.each([
    ['disabled', 'per_dex_and_separate_spot'],
    ['unifiedAccount', 'spot'],
  ])('sources balances correctly for %s and queries both DEXs', async (mode, source) => {
    const { session, reader, latest } = setup(mode);
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    const v = session.getSnapshot();
    expect(v.connection).toBe('LIVE');
    expect(v.balanceSource).toBe(source);
    expect(v.sources.native.data?.marginSummary?.accountValue).toBe('100');
    expect(v.sources.xyz.data?.marginSummary?.accountValue).toBe('200');
    expect(v.sources.spot.data?.balances[0]?.value?.total).toBe('1234.5');
    expect(
      reader.request.mock.calls
        .filter(([q]) => q.type === 'frontendOpenOrders')
        .map(([q]) => ('dex' in q ? q.dex : null)),
    ).toEqual(['', 'xyz']);
    expect(v.activeSubscriptions).toBe(6);
    expect(v.acknowledgedSubscriptions).toBe(6);
    expect(v.metrics.invalidFrames).toBe(0);
  });
  it.each(['default', 'future', 'dexAbstraction', 'portfolioMargin'])(
    'degrades unsupported or unknown mode %s without hiding positions',
    async (mode) => {
      const { session, latest } = setup(mode);
      session.setAccount(fixture.user);
      await flush();
      latest().open();
      latest().seed();
      const v = session.getSnapshot();
      expect(v.connection).toBe('DEGRADED');
      expect(v.modeSupported).toBe(false);
      expect(v.sources.xyz.data?.positions[0]?.value?.coin).toBe('xyz:NVDA');
      if (mode === 'portfolioMargin')
        expect(latest().sent).toContainEqual({
          method: 'subscribe',
          subscription: { type: 'spotState', user: fixture.user, isPortfolioMargin: true },
        });
    },
  );
  it('does not confuse ack with first account data', async () => {
    const { session, latest } = setup();
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    for (const s of latest().sent) latest().emit('subscriptionResponse', s);
    expect(session.getSnapshot().connection).toBe('SYNCING');
  });
  it('counts equivalent spot acknowledgements once and ignores unrelated receipts', async () => {
    const { session, latest } = setup('unifiedAccount');
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    const acknowledge = (subscription: unknown, method = 'subscribe') =>
      latest().emit('subscriptionResponse', { method, subscription });
    const spot = { type: 'spotState', user: fixture.user, ignorePortfolioMargin: false };
    acknowledge({ ...spot, user: fixture.otherUser });
    acknowledge({ ...spot, ignorePortfolioMargin: true });
    acknowledge(spot, 'unsubscribe');
    expect(session.getSnapshot().acknowledgedSubscriptions).toBe(0);
    acknowledge(spot);
    acknowledge({ type: 'spotState', user: fixture.user, isPortfolioMargin: false });
    acknowledge({ type: 'spotState', user: fixture.user });
    expect(session.getSnapshot().acknowledgedSubscriptions).toBe(1);
    expect(session.getSnapshot().connection).toBe('SYNCING');
    latest().seed();
    expect(session.getSnapshot().acknowledgedSubscriptions).toBe(6);
    expect(session.getSnapshot().connection).toBe('LIVE');
    expect(session.getSnapshot().metrics.invalidFrames).toBe(0);
  });
  it('clears A immediately, rejects late HTTP and WS even for A→B→A', async () => {
    const { session, reader, latest, wires } = setup();
    const late = deferred<AccountSnapshot>();
    reader.request.mockImplementation(async (q) =>
      q.type === 'spotClearinghouseState' && q.user === fixture.user
        ? late.promise
        : accountSnapshot(q),
    );
    session.setAccount(fixture.user);
    await flush();
    session.setAccount(fixture.otherUser);
    expect(session.getSnapshot().sources.xyz.data).toBe(null);
    await flush();
    latest().open();
    latest().seed();
    const old = latest();
    reader.request.mockImplementation(async (q) => accountSnapshot(q));
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    late.resolve(
      accountSnapshot({ type: 'spotClearinghouseState', user: fixture.user }, { balances: [] }),
    );
    old.emit('spotState', { user: fixture.user, spotState: { balances: [] } });
    await flush();
    expect(session.getSnapshot().sources.spot.data?.balances).toHaveLength(2);
    expect(wires.filter((w) => !w.closed)).toHaveLength(1);
    expect(session.getSnapshot().metrics.ignoredOld).toBeGreaterThan(0);
  });
  it('waits for every HTTP baseline before opening the untimestamped WS handoff', async () => {
    const { session, reader, wires, latest } = setup();
    const slow = deferred<AccountSnapshot>();
    reader.request.mockImplementation(async (q) =>
      q.type === 'frontendOpenOrders' && q.dex === 'xyz' ? slow.promise : accountSnapshot(q),
    );
    session.setAccount(fixture.user);
    await flush();
    expect(wires).toHaveLength(0);
    slow.resolve(accountSnapshot({ type: 'frontendOpenOrders', user: fixture.user, dex: 'xyz' }));
    await flush();
    latest().open();
    latest().seed();
    latest().emit('openOrders', { user: fixture.user, dex: 'xyz', orders: [] });
    expect(session.getSnapshot().sources.xyzOrders.data?.orders).toEqual([]);
  });
  it('isolates a failed DEX source and recovers without showing false empty state', async () => {
    const { session, reader, latest } = setup();
    reader.request.mockImplementation(async (q) => {
      if (q.type === 'clearinghouseState' && q.dex === 'xyz')
        throw Object.assign(new Error(), { status: 429 });
      return accountSnapshot(q);
    });
    session.setAccount(fixture.user);
    await flush();
    expect(session.getSnapshot().sources.xyz).toMatchObject({
      data: null,
      error: 'HTTP_429',
      health: 'unavailable',
    });
    expect(session.getSnapshot().sources.native.data).not.toBe(null);
    latest().open();
    latest().seed();
    expect(session.getSnapshot().sources.xyz.error).toBe(null);
  });
  it('rechecks mode on foreground, discards hidden traffic, and polls both DEXs', async () => {
    const { session, reader, latest } = setup();
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    const old = latest();
    session.setVisible(false);
    expect(old.closed).toBe(true);
    const count = reader.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(reader.request).toHaveBeenCalledTimes(count);
    reader.request.mockImplementation(async (q) =>
      accountSnapshot(q, accountRaw(q, 'unifiedAccount')),
    );
    session.setVisible(true);
    await flush();
    latest().open();
    latest().seed();
    expect(session.getSnapshot().effectiveMode).toBe('unified');
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(reader.request.mock.calls.filter(([q]) => q.type === 'userAbstraction')).toHaveLength(3);
  });
  it('reconnects with fresh mode and HTTP snapshots after missing pong', async () => {
    const { session, reader, latest } = setup('disabled', 120_000);
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    await vi.advanceTimersByTimeAsync(30_001);
    expect(session.getSnapshot().connection).toBe('RECONNECTING');
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    expect(reader.request.mock.calls.filter(([q]) => q.type === 'userAbstraction')).toHaveLength(2);
    latest().open();
    latest().seed();
    expect(session.getSnapshot().connection).toBe('LIVE');
  });
  it('marks old fields stale even if the connection remains active', async () => {
    const { session, latest } = setup('disabled', 120_000);
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    vi.setSystemTime(NOW + 61_000);
    expect(session.getSnapshot().sources.spot.health).toBe('stale');
    expect(session.getSnapshot().effectiveMode).toBe('unknown');
  });
  it('clears immediately on disconnect and cancels every owned timer', async () => {
    const { session, latest } = setup();
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    session.setAccount(null);
    expect(session.getSnapshot()).toMatchObject({
      address: null,
      activeSubscriptions: 0,
      metrics: { ownedTimers: 0 },
    });
    expect(session.getSnapshot().sources.xyz.data).toBe(null);
    expect(latest().closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('rejects wrong-user frames and detaches 20 rapid market generations', async () => {
    const { session, latest, wires } = setup();
    session.setAccount(fixture.user);
    await flush();
    latest().open();
    latest().seed();
    latest().emit('spotState', { user: fixture.otherUser, spotState: { balances: [] } });
    expect(session.getSnapshot().sources.spot.data?.balances).toHaveLength(2);
    for (let i = 0; i < 20; i++) {
      session.select(i % 2 ? 'xyz:NVDA' : 'xyz:TSLA');
      await flush();
      if (!latest().closed) {
        latest().open();
        latest().seed();
      }
    }
    expect(wires.filter((w) => !w.closed).length).toBeLessThanOrEqual(1);
    expect(session.getSnapshot().coin).toBe('xyz:NVDA');
  });
});
