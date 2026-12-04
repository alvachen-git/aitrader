import { expect, type Page, type WebSocketRoute, type Route } from '@playwright/test';
import { recoverTypedDataAddress } from 'viem';
import { buildApprovalTypedData } from '../../packages/execution-client/src/wallet/typed-data';
import { buildL1TypedData } from '../../packages/execution-client/src/wallet/l1';
import { approvalActionSchema } from '../../packages/execution-domain/src';
import { loadTestnetCaptures, testnetMetadata } from './testnet';
import { TestnetRegistry } from '../../packages/execution-client/src/registry';
import { syntheticAddress } from './signing';

type Order = {
  coin: string;
  side: 'A' | 'B';
  limitPx: string;
  sz: string;
  origSz: string;
  oid: number;
  timestamp: number;
  cloid: string;
  reduceOnly: boolean;
};
export async function tradingNetwork(
  page: Page,
  signatureChainId = '0x38',
  network: 'testnet' | 'mainnet' = 'testnet',
) {
  const captures = await loadTestnetCaptures();
  const api = network === 'mainnet' ? 'api.hyperliquid.xyz' : 'api.hyperliquid-testnet.xyz';
  const forbiddenApi =
    network === 'mainnet' ? 'api.hyperliquid-testnet.xyz' : 'api.hyperliquid.xyz';
  // Synthetic mainnet layout deliberately has different asset IDs. Never treat it as a live capture.
  const metadata = await testnetMetadata();
  if (network === 'mainnet') {
    for (const snapshot of [...metadata, ...captures.map((c) => c.snapshot)]) {
      if (snapshot.request.type !== 'meta') continue;
      const data = snapshot.data as { universe: { name: string }[] };
      data.universe.unshift({
        ...data.universe[0]!,
        name: (snapshot.request.dex ? snapshot.request.dex + ':' : '') + 'SYNTHETIC_EXTRA_ASSET',
      });
    }
  }
  const markets = (await TestnetRegistry.create(metadata)).markets;
  const state = {
    sockets: [] as WebSocketRoute[],
    marketSockets: [] as WebSocketRoute[],
    pauseMarket: false,
    now: Date.now,
    orderExpiries: [] as number[],
    subscriptions: [] as { type: string; user: string; aggregateByTime?: boolean }[],
    socketMessages: [] as { method: string }[],
    reads: [] as string[],
    wsPostSupported: false,
    wsWrites: [] as string[],
    failOrderHistory: false,
    infoDelayMs: 0,
    exchangeDelayMs: 0,
    delays: {} as Record<string, number>,
    failRecovery: false,
    failRecentFills: false,
    loseCancelResponse: false,
    fillWinsCancel: false,
    fillOnCancel: new Set<number>(),
    hiddenStatus: new Set<number>(),
    pushBeforeReceipt: false,
    receiptDelayMs: 0,
    orderReceiptGate: null as Promise<void> | null,
    agents: [] as { address: string; name: string; validUntil: number }[],
    orders: [] as Order[],
    statuses: new Map<number, { order: Order; status: string; statusTimestamp: number }>(),
    fills: [] as unknown[],
    writes: [] as string[],
    nonces: [] as number[],
    forbidden: [] as string[],
    position: 0,
    positionCoin: 'BTC',
    xyzMark: '200',
    xyzOracle: '200',
    xyzAtCap: false,
    failXyz: false,
    rejectOrder: false,
    rejectBatchIndexes: [] as number[],
    rejectCancelIndexes: [] as number[],
    mismatchBatchResponse: false,
    batchSizes: [] as number[],
    loseOrderResponse: false,
    unknownOrder: false,
    failBook: false,
    failCandles: false,
    failDisplayQuotes: false,
    oneSidedBook: false,
    funds: '1000',
    spotFunds: null as string | null,
    spotHold: '0',
    failSpot: false,
    mode: 'disabled',
    marginType: 'cross' as 'cross' | 'isolated',
    leverage: 5,
    denyApproval: false,
    partial: false,
    oid: 8000,
  };
  // Never connect synthetic test accounts to the real WebSocket server.
  await page.routeWebSocket(`wss://${api}/ws`, (socket) => {
    let marketCoin = '';
    const sendMarket = () => {
      if (!marketCoin || state.pauseMarket) return;
      const base = marketCoin === 'BTC' ? 60000 : Number(state.xyzMark);
      if (!state.failDisplayQuotes)
        socket.send(
          JSON.stringify({
            channel: 'activeAssetCtx',
            data: {
              coin: marketCoin,
              ctx: { markPx: String(base), prevDayPx: String(base * 0.98), dayNtlVlm: '123456' },
            },
          }),
        );
      if (!state.failBook)
        socket.send(
          JSON.stringify({
            channel: 'l2Book',
            data: {
              coin: marketCoin,
              time: state.now(),
              levels: [
                Array.from({ length: 10 }, (_, i) => ({ px: String(base - i), sz: '0.1', n: 1 })),
                state.oneSidedBook
                  ? []
                  : Array.from({ length: 10 }, (_, i) => ({
                      px: String(base + 1 + i),
                      sz: '0.2',
                      n: 1,
                    })),
              ],
            },
          }),
        );
    };
    const timer = setInterval(sendMarket, 1000);
    socket.onClose(() => clearInterval(timer));
    page.once('close', () => clearInterval(timer));
    socket.onMessage((message) => {
      const request = JSON.parse(String(message));
      if (request.method === 'post') {
        if (!state.wsPostSupported) {
          socket.close();
          return;
        }
        if (request.request.type === 'info') {
          socket.send(
            JSON.stringify({
              channel: 'post',
              data: { id: request.id, response: { type: 'info', payload: { universe: [] } } },
            }),
          );
        } else {
          state.wsWrites.push(request.request.payload.action.type);
          void handleRequest({
            request: () => ({
              postDataJSON: () => request.request.payload,
              url: () => `https://${api}/exchange`,
            }),
            fulfill: async (result: { json: unknown }) =>
              socket.send(
                JSON.stringify({
                  channel: 'post',
                  data: { id: request.id, response: { type: 'action', payload: result.json } },
                }),
              ),
            abort: async () => socket.close(),
          } as unknown as Route);
        }
        return;
      }
      if (
        request.subscription &&
        ['activeAssetCtx', 'l2Book', 'trades', 'candle'].includes(request.subscription.type)
      ) {
        expect(request.method).toBe('subscribe');
        expect(request.subscription).not.toHaveProperty('user');
        if (!state.marketSockets.includes(socket)) state.marketSockets.push(socket);
        marketCoin = request.subscription.coin;
        socket.send(JSON.stringify({ channel: 'subscriptionResponse', data: request }));
        sendMarket();
        return;
      }
      if (marketCoin) {
        if (request.method === 'ping') socket.send(JSON.stringify({ channel: 'pong' }));
        return;
      }
      if (!state.sockets.includes(socket)) state.sockets.push(socket);
      state.socketMessages.push(request);
      if (request.method === 'ping') socket.send(JSON.stringify({ channel: 'pong' }));
      else {
        expect(request.method).toBe('subscribe');
        expect(['orderUpdates', 'userFills']).toContain(request.subscription.type);
        expect(request.subscription.user).toBe(syntheticAddress);
        expect(request.subscription).not.toHaveProperty('dex');
        state.subscriptions.push(request.subscription);
        socket.send(JSON.stringify({ channel: 'subscriptionResponse', data: request }));
      }
    });
  });
  await page.routeWebSocket(`wss://${forbiddenApi}/**`, (socket) => {
    state.forbidden.push(socket.url());
    socket.close();
  });
  await page.route(`https://${forbiddenApi}/**`, async (route) => {
    state.forbidden.push(route.request().url());
    await route.abort();
  });
  const handleRequest = async (route: Route) => {
    const body = route.request().postDataJSON();
    const delay =
      state.delays[body.type ?? body.action?.type] ??
      (route.request().url().endsWith('/exchange') ? state.exchangeDelayMs : state.infoDelayMs);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const url = route.request().url(),
      now = state.now();
    if (url.endsWith('/exchange')) {
      const { action, nonce, signature, expiresAfter } = body;
      state.writes.push(action.type);
      state.nonces.push(nonce);
      if (action.type === 'order') state.orderExpiries.push(expiresAfter);
      const raw = (signature.r +
        signature.s.slice(2) +
        Number(signature.v).toString(16)) as `0x${string}`;
      if (action.type === 'approveAgent') {
        const typed = buildApprovalTypedData(
          approvalActionSchema.parse({
            ...action,
            hyperliquidChain: 'Testnet',
            agentName: action.agentName.replace('StockPerpMain', 'StockPerpTest'),
          }),
        );
        const chain = network === 'mainnet' ? 'Mainnet' : 'Testnet';
        const approval = {
          ...typed,
          message: { ...typed.message, hyperliquidChain: chain, agentName: action.agentName },
        };
        expect(action.hyperliquidChain).toBe(chain);
        expect(action.agentName).toMatch(
          network === 'mainnet' ? /^StockPerpMain valid_until / : /^StockPerpTest valid_until /,
        );
        expect(action.signatureChainId).toBe(signatureChainId);
        expect(
          (
            await recoverTypedDataAddress({ ...approval, signature: raw } as unknown as Parameters<
              typeof recoverTypedDataAddress
            >[0])
          ).toLowerCase(),
        ).toBe(syntheticAddress);
        if (state.denyApproval) {
          await route.fulfill({ json: { status: 'err', response: 'Synthetic approval denied' } });
          return;
        }
        state.agents = [
          {
            address: action.agentAddress,
            name: network === 'mainnet' ? 'StockPerpMain' : 'StockPerpTest',
            validUntil: Number(action.agentName.split(' ').at(-1)),
          },
        ];
        await route.fulfill({ json: { status: 'ok', response: { type: 'default' } } });
        return;
      }
      const baseTyped = buildL1TypedData(action, nonce, expiresAfter);
      const typed = {
        ...baseTyped,
        message: { ...baseTyped.message, source: network === 'mainnet' ? 'a' : 'b' },
      };
      expect(typed.domain.chainId).toBe(1337);
      const recovered = await recoverTypedDataAddress({
        ...typed,
        signature: raw,
      } as unknown as Parameters<typeof recoverTypedDataAddress>[0]);
      expect(recovered.toLowerCase()).toBe(state.agents[0]?.address);
      expect(expiresAfter).toBeGreaterThan(now);
      expect(JSON.stringify(body)).not.toContain('builder');
      if (action.type === 'order') {
        state.batchSizes.push(action.orders.length);
        if (state.rejectOrder) {
          await route.fulfill({
            json: {
              status: 'ok',
              response: {
                type: 'order',
                data: { statuses: action.orders.map(() => ({ error: 'Market is halted' })) },
              },
            },
          });
          return;
        }
        if (state.unknownOrder) {
          await route.abort();
          return;
        }
        const statuses: unknown[] = [];
        for (const [index, o] of action.orders.entries()) {
          if (state.rejectBatchIndexes.includes(index)) {
            statuses.push({ error: 'Synthetic item rejection' });
            continue;
          }
          const oid = ++state.oid;
          const order: Order = {
            coin: markets.find((m) => m.reference.assetId === o.a)!.reference.key.coin,
            side: o.b ? 'B' : 'A',
            limitPx: o.p,
            sz: o.s,
            origSz: o.s,
            oid,
            timestamp: now,
            cloid: o.c,
            reduceOnly: o.r,
          };
          const mark = order.coin === 'BTC' ? 60000 : Number(state.xyzMark);
          const crosses = o.b ? Number(o.p) >= mark + 1 : Number(o.p) <= mark;
          let status = 'open';
          if (crosses || state.partial) {
            const filled = state.partial ? Number(o.s) / 2 : Number(o.s);
            state.position += (o.b ? 1 : -1) * filled;
            state.positionCoin = order.coin;
            order.sz = String(Number(o.s) - filled);
            status = state.partial ? 'open' : 'filled';
            state.fills.push({
              coin: order.coin,
              px: o.p,
              sz: String(filled),
              side: order.side,
              time: now,
              startPosition: '0',
              dir: o.r ? 'Close Long' : 'Open Long',
              closedPnl: '0',
              hash: 'synthetic',
              oid,
              crossed: true,
              fee: '0.001',
              tid: oid,
              feeToken: 'USDC',
            });
          }
          if (status === 'open') state.orders.push(order);
          state.statuses.set(oid, { order, status, statusTimestamp: now });
          if (state.pushBeforeReceipt) {
            const frame = JSON.stringify({
              channel: 'orderUpdates',
              data: [state.statuses.get(oid)],
            });
            state.sockets.forEach((socket) => {
              socket.send(frame);
              socket.send(frame);
            });
          }
          statuses.push(
            status === 'filled'
              ? { filled: { oid, totalSz: o.s, avgPx: o.p } }
              : { resting: { oid } },
          );
        }
        if (state.orderReceiptGate) await state.orderReceiptGate;
        if (state.receiptDelayMs)
          await new Promise((resolve) => setTimeout(resolve, state.receiptDelayMs));
        if (state.loseOrderResponse) {
          await route.abort();
          return;
        }
        await route.fulfill({
          json: {
            status: 'ok',
            response: {
              type: 'order',
              data: {
                statuses: state.mismatchBatchResponse ? statuses.slice(1) : statuses,
              },
            },
          },
        });
        return;
      }
      if (action.type === 'cancel') {
        state.batchSizes.push(action.cancels.length);
        const statuses: unknown[] = [];
        for (const [index, item] of action.cancels.entries()) {
          if (state.rejectCancelIndexes.includes(index)) {
            statuses.push({ error: 'Synthetic cancel rejection' });
            continue;
          }
          const oid = item.o,
            record = state.statuses.get(oid);
          expect(markets.find((m) => m.reference.assetId === item.a)?.reference.key.coin).toBe(
            record?.order.coin,
          );
          state.orders = state.orders.filter((o) => o.oid !== oid);
          if (record) {
            record.status =
              state.fillWinsCancel || state.fillOnCancel.has(oid) ? 'filled' : 'canceled';
            if (record.status === 'filled') {
              const size = record.order.sz;
              state.position += Number(size);
              state.positionCoin = record.order.coin;
              record.order.sz = '0';
              state.fills.push({
                coin: record.order.coin,
                px: record.order.limitPx,
                sz: size,
                side: record.order.side,
                time: now,
                startPosition: '0',
                dir: 'Open Long',
                closedPnl: '0',
                hash: 'synthetic',
                oid,
                crossed: true,
                fee: '0.001',
                tid: oid,
                feeToken: 'USDC',
              });
            }
            record.statusTimestamp = now;
          }
          statuses.push('success');
        }
        if (state.loseCancelResponse) {
          await route.abort();
          return;
        }
        await route.fulfill({
          json: { status: 'ok', response: { type: 'cancel', data: { statuses } } },
        });
        return;
      }
      state.forbidden.push(action.type);
      await route.abort();
      return;
    }
    if (!url.endsWith('/info')) {
      state.forbidden.push(url);
      await route.abort();
      return;
    }
    if ('user' in body) expect(body.user).toBe(syntheticAddress);
    state.reads.push(body.type);
    if (
      state.failRecovery &&
      ['orderStatus', 'frontendOpenOrders', 'userFillsByTime'].includes(body.type)
    ) {
      await route.fulfill({ status: 429, body: 'synthetic rate limit' });
      return;
    }
    let value: unknown;
    if (body.type === 'recentTrades') value = [];
    else if (body.type === 'historicalOrders') {
      if (state.failOrderHistory) {
        await route.fulfill({ status: 503, body: 'unavailable' });
        return;
      }
      value = [...state.statuses.values()];
    } else if (body.type === 'userRateLimit')
      value = { nRequestsUsed: 0, nRequestsCap: 10000, nRequestsSurplus: 0 };
    else if (body.type === 'extraAgents') value = state.agents;
    else if (body.type === 'userAbstraction') value = state.mode;
    else if (body.type === 'clearinghouseState')
      value = {
        withdrawable: state.funds,
        assetPositions:
          state.position && body.dex === (state.positionCoin.includes(':') ? 'xyz' : '')
            ? [
                {
                  position: {
                    coin: state.positionCoin,
                    szi: String(state.position),
                    entryPx:
                      state.positionCoin === 'BTC' ? '60001' : String(Number(state.xyzMark) + 1),
                    leverage: { type: state.marginType, value: state.leverage },
                    unrealizedPnl: '-0.12',
                    marginUsed: '2.4',
                    liquidationPx: null,
                  },
                },
              ]
            : [],
      };
    else if (body.type === 'spotClearinghouseState') {
      if (state.failSpot) {
        await route.fulfill({ status: 503, body: 'unavailable' });
        return;
      }
      value = {
        balances: [
          { coin: 'USDC', token: 0, total: state.spotFunds ?? state.funds, hold: state.spotHold },
        ],
      };
    } else if (body.type === 'activeAssetData')
      value = {
        user: body.user,
        coin: body.coin,
        markPx: body.coin === 'BTC' ? '60000' : state.xyzMark,
        leverage: { type: state.marginType, value: state.leverage },
      };
    else if (body.type === 'userFees') value = { userCrossRate: '0.00045', userAddRate: '0.00015' };
    else if (body.type === 'frontendOpenOrders')
      value = state.orders.filter((o) => body.dex === (o.coin.includes(':') ? 'xyz' : ''));
    else if (body.type === 'orderStatus') {
      const record = [...state.statuses.values()].find(
        (v) => v.order.oid === body.oid || v.order.cloid === body.oid,
      );
      value =
        record && !state.hiddenStatus.has(record.order.oid)
          ? { status: 'order', order: record }
          : { status: 'unknownOid' };
    } else if (body.type === 'userFills') {
      expect(body.aggregateByTime).toBe(false);
      if (state.failRecentFills) {
        await route.fulfill({ status: 503, body: 'unavailable' });
        return;
      }
      value = state.fills;
    } else if (body.type === 'userFillsByTime') value = state.fills;
    else if (body.type === 'l2Book') {
      if (state.failBook) {
        await route.fulfill({ status: 503, body: 'unavailable' });
        return;
      }
      value = {
        coin: body.coin,
        time: now,
        levels: [
          [{ px: body.coin === 'BTC' ? '60000' : state.xyzMark, sz: '10', n: 1 }],
          state.oneSidedBook
            ? []
            : [
                {
                  px: body.coin === 'BTC' ? '60001' : String(Number(state.xyzMark) + 1),
                  sz: '10',
                  n: 1,
                },
              ],
        ],
      };
    } else if (body.type === 'candleSnapshot') {
      if (state.failCandles) {
        await route.fulfill({ status: 503, body: 'unavailable' });
        return;
      }
      const step = (
        { '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 } as Record<string, number>
      )[body.req.interval]!;
      const base = body.req.coin === 'BTC' ? 60000 : Number(state.xyzMark);
      value = Array.from({ length: 180 }, (_, i) => {
        const t = body.req.startTime + step * i;
        const o = base * (0.97 + i * 0.00016 + Math.sin(i / 9) * 0.006);
        const c = o + Math.cos(i * 1.7) * base * 0.0015;
        return {
          t,
          T: t + step - 1,
          s: body.req.coin,
          i: body.req.interval,
          o: o.toFixed(2),
          c: c.toFixed(2),
          h: (Math.max(o, c) + base * 0.001).toFixed(2),
          l: (Math.min(o, c) - base * 0.001).toFixed(2),
          v: (0.3 + (i % 9) * 0.1).toFixed(2),
          n: i + 1,
        };
      });
    } else if (body.type === 'metaAndAssetCtxs' && body.dex === '') {
      if (state.failDisplayQuotes) {
        await route.fulfill({ status: 503, body: 'unavailable' });
        return;
      }
      value = [
        { universe: [{ name: 'BTC' }] },
        [{ markPx: '60000', prevDayPx: '59000', dayNtlVlm: '12457890' }],
      ];
    } else if (
      ['metaAndAssetCtxs', 'perpDexLimits', 'perpsAtOpenInterestCap'].includes(body.type)
    ) {
      expect(body.dex).toBe('xyz');
      if (state.failXyz) {
        await route.fulfill({ status: 503, body: 'unavailable' });
        return;
      }
      const meta = captures.find(
        (r) => r.snapshot.request.type === 'meta' && r.snapshot.request.dex === 'xyz',
      )!.snapshot.data as { universe: { name: string }[] };
      if (body.type === 'metaAndAssetCtxs')
        value = [
          meta,
          meta.universe.map(() => ({
            markPx: state.xyzMark,
            oraclePx: state.xyzOracle,
            openInterest: '1',
            prevDayPx: '195',
            dayNtlVlm: '2345678',
          })),
        ];
      else if (body.type === 'perpDexLimits')
        value = {
          totalOiCap: '100000000',
          oiSzCapPerPerp: '10000',
          coinToOiCap: meta.universe.map((a) => [a.name, '10000000']),
        };
      else value = state.xyzAtCap ? ['xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'] : [];
    } else {
      const row = captures.find((r) => JSON.stringify(r.snapshot.request) === JSON.stringify(body));
      if (!row) {
        state.forbidden.push(body.type);
        await route.abort();
        return;
      }
      value = row.snapshot.data;
    }
    await route.fulfill({ json: value });
  };
  await page.route(`https://${api}/**`, handleRequest);
  return state;
}
