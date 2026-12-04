import { describe, expect, it, vi } from 'vitest';
import {
  AccountInfoReader,
  ReadOnlyHttpTransport,
  S1ReadScheduler,
  accountWeight,
} from '../../packages/hyperliquid-adapter/src';
import {
  decodeAccountResponse,
  parseAccountRequest,
  AccountResponseError,
} from '../../packages/hyperliquid-adapter/src/account/schema';
import { decodeAccountMessage } from '../../packages/hyperliquid-adapter/src/account/protocol';
import { fixture } from '../helpers/accounts';
import { createAccountSocketFactory } from '../../packages/hyperliquid-adapter/src/quotes/socket';

describe('account contracts (synthetic)', () => {
  it('keeps the account socket restricted to its own read-only subscriptions', () => {
    const native = Object.assign(new EventTarget(), {
      readyState: 1 as const,
      send: vi.fn(),
      close: vi.fn(),
    });
    const socket = createAccountSocketFactory({ createSocket: () => native })({
      open: () => {},
      message: () => {},
      close: () => {},
      error: () => {},
    });
    socket.send({
      method: 'subscribe',
      subscription: { type: 'clearinghouseState', user: fixture.user, dex: 'xyz' },
    });
    for (const input of [
      { method: 'post', request: { type: 'action' } },
      { method: 'subscribe', subscription: { type: 'l2Book', coin: 'xyz:NVDA' } },
      { method: 'subscribe', subscription: { type: 'openOrders', user: fixture.user } },
    ])
      expect(() => socket.send(input)).toThrow();
    expect(native.send).toHaveBeenCalledTimes(1);
    socket.close();
  });
  it('binds the browser fetch receiver at the native transport boundary', async () => {
    vi.stubGlobal('fetch', function (this: unknown) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(new Response('"disabled"'));
    });
    try {
      const snapshot = await new AccountInfoReader().request({
        type: 'userAbstraction',
        user: fixture.user,
      });
      expect(snapshot.response.data).toEqual({ raw: 'disabled', mode: 'standard' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each([
    ['disabled', 'standard'],
    ['unifiedAccount', 'unified'],
    ['portfolioMargin', 'portfolio_margin'],
    ['dexAbstraction', 'legacy'],
    ['default', 'unknown'],
    ['future', 'unknown'],
  ])('preserves mode %s without guessing', (raw, mode) => {
    expect(
      decodeAccountResponse({ type: 'userAbstraction', user: fixture.user }, raw).data,
    ).toEqual({ raw, mode });
  });
  it('preserves each token, explicit DEX, missing prices and trigger order fields', () => {
    const spot = decodeAccountResponse(
      { type: 'spotClearinghouseState', user: fixture.user },
      fixture.spot,
    );
    expect(
      spot.type === 'spotClearinghouseState' && spot.data.balances.map((r) => r.value?.total),
    ).toEqual(['1234.5', '77']);
    const perp = decodeAccountResponse(
      { type: 'clearinghouseState', user: fixture.user, dex: 'xyz' },
      fixture.xyz,
    );
    expect(perp.type === 'clearinghouseState' && perp.data.positions[0]?.value?.liquidationPx).toBe(
      null,
    );
    const orders = decodeAccountResponse(
      { type: 'frontendOpenOrders', user: fixture.user, dex: 'xyz' },
      fixture.xyzOrders,
    );
    expect('orders' in orders.data && orders.data.orders[0]?.value).toMatchObject({
      isTrigger: true,
      triggerPx: '100',
      reduceOnly: true,
    });
  });
  it('does not turn missing lists or invalid modes into empty accounts', () => {
    for (const type of [
      'clearinghouseState',
      'spotClearinghouseState',
      'frontendOpenOrders',
      'userAbstraction',
    ] as const) {
      const request = parseAccountRequest({
        type,
        user: fixture.user,
        ...(['clearinghouseState', 'frontendOpenOrders'].includes(type) ? { dex: 'xyz' } : {}),
      });
      expect(() => decodeAccountResponse(request, null)).toThrow(AccountResponseError);
    }
  });
  it('retains invalid row counts and coin hints rather than hiding risk', () => {
    const result = decodeAccountResponse(
      { type: 'clearinghouseState', user: fixture.user, dex: 'xyz' },
      {
        ...fixture.xyz,
        assetPositions: [
          { type: 'oneWay', position: { coin: 'xyz:NVDA', szi: 'NaN' } },
          ...fixture.xyz.assetPositions,
        ],
      },
    );
    if (result.type !== 'clearinghouseState') throw new Error();
    expect(result.data.positions).toHaveLength(2);
    expect(result.data.positions[0]).toMatchObject({ value: null, coin: 'xyz:NVDA' });
  });
  it('quarantines duplicate identities and cross-DEX rows', () => {
    const result = decodeAccountResponse(
      { type: 'frontendOpenOrders', user: fixture.user, dex: 'xyz' },
      [
        ...fixture.xyzOrders,
        ...fixture.xyzOrders,
        { ...fixture.xyzOrders[0], coin: 'other:NVDA', oid: 999 },
      ],
    );
    expect('orders' in result.data && result.data.orders.map((r) => r.value !== null)).toEqual([
      true,
      false,
      false,
    ]);
  });
  it.each(['NaN', 'Infinity', '1e4', '', 12])(
    'rejects unsafe decimal values %s without losing valid siblings',
    (value) => {
      const raw = {
        balances: [{ ...fixture.spot.balances[0], total: value }, fixture.spot.balances[1]],
      };
      const response = decodeAccountResponse(
        { type: 'spotClearinghouseState', user: fixture.user },
        raw,
      );
      expect(
        response.type === 'spotClearinghouseState' &&
          response.data.balances.map((r) => r.value !== null),
      ).toEqual([false, true]);
    },
  );
  it('keeps limits raw and rejects another account or coin', () => {
    const request = { type: 'activeAssetData', user: fixture.user, coin: 'xyz:NVDA' } as const;
    expect(decodeAccountResponse(request, fixture.limits).data).toMatchObject({
      directionSemantics: 'unconfirmed',
    });
    expect(() =>
      decodeAccountResponse(request, { ...fixture.limits, user: fixture.otherUser }),
    ).toThrow();
    expect(() => decodeAccountResponse(request, { ...fixture.limits, coin: 'xyz:TSLA' })).toThrow();
  });
  it('requires DEX and rejects writes/public requests at the account reader boundary', () => {
    for (const request of [
      { type: 'frontendOpenOrders', user: fixture.user },
      { type: 'meta', dex: 'xyz' },
      { type: 'order', user: fixture.user },
    ])
      expect(() => parseAccountRequest(request)).toThrow();
  });
  it('normalizes WS identity, replaces order snapshots and allows missing WS time', () => {
    const frame = decodeAccountMessage(
      JSON.stringify({
        channel: 'openOrders',
        data: { user: fixture.user, dex: 'xyz', orders: [] },
      }),
    );
    expect(frame).toMatchObject({ channel: 'openOrders', data: { orders: [] } });
    const { time: _time, ...raw } = fixture.xyz;
    void _time;
    expect(
      decodeAccountMessage(
        JSON.stringify({
          channel: 'clearinghouseState',
          data: { user: fixture.user, dex: 'xyz', clearinghouseState: raw },
        }),
      ),
    ).toMatchObject({ data: { time: null } });
  });
  it('uses fixed mainnet, no-store, and returns source errors, not zeros', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(fixture.spot)));
    const reader = new AccountInfoReader(new ReadOnlyHttpTransport({ fetch: request }));
    await reader.request({ type: 'spotClearinghouseState', user: fixture.user });
    expect(request).toHaveBeenCalledWith(
      'https://api.hyperliquid.xyz/info',
      expect.objectContaining({ cache: 'no-store', credentials: 'omit' }),
    );
    request.mockResolvedValue(new Response('{}', { status: 503 }));
    await expect(
      reader.request({ type: 'spotClearinghouseState', user: fixture.user }),
    ).rejects.toMatchObject({ status: 503 });
  });
  it('shares one budget for market and account reads and uses current official weights', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify(body.type === 'userAbstraction' ? 'disabled' : []));
    });
    const scheduler = new S1ReadScheduler(new ReadOnlyHttpTransport({ fetch: request }));
    await Promise.all([
      scheduler.public.request({ type: 'perpDexs' }),
      scheduler.account.request({ type: 'userAbstraction', user: fixture.user }),
      scheduler.account.request({ type: 'userAbstraction', user: fixture.user }),
    ]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(scheduler.metrics.totalWeight).toBe(40);
    expect(accountWeight({ type: 'spotClearinghouseState', user: fixture.user })).toBe(2);
    expect(accountWeight({ type: 'frontendOpenOrders', user: fixture.user, dex: 'xyz' })).toBe(20);
    scheduler.dispose();
  });
});
