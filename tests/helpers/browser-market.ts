import { expect, type Page, type WebSocketRoute } from '@playwright/test';
import synthetic from '../fixtures/synthetic/market-registry.json' with { type: 'json' };
import { parseInfoRequest } from '../../packages/hyperliquid-adapter/src/policy';
import { quoteSubscriptionSchema } from '../../packages/hyperliquid-adapter/src/quotes/protocol';
import { accountSubscriptionSchema } from '../../packages/hyperliquid-adapter/src/account/protocol';
import { accountRaw, fixture } from './account-data';
import { observedAccountAck } from './account-ack';

const prices: Record<string, number> = { 'xyz:NVDA': 123, 'xyz:TSLA': 345, 'xyz:AMD': 210 };
const periods: Record<string, number> = { '1m': 60_000, '15m': 900_000, '1h': 3_600_000 };
export function marketContext(coin: string) {
  return {
    ...synthetic.context,
    markPx: String(prices[coin] ?? 10),
    oraclePx: String((prices[coin] ?? 10) - 1),
    openInterest: '135790',
    dayNtlVlm: '23845762.12',
  };
}
function book(coin: string, oneSided = false) {
  const px = prices[coin] ?? 10;
  return {
    coin,
    time: Date.now(),
    levels: [
      Array.from({ length: 12 }, (_, i) => ({
        px: (px - 0.1 - i * 0.1).toFixed(2),
        sz: (i * 0.5 + 1).toFixed(2),
        n: 2,
      })),
      oneSided
        ? []
        : Array.from({ length: 12 }, (_, i) => ({
            px: (px + 0.1 + i * 0.1).toFixed(2),
            sz: (i * 0.3 + 2).toFixed(2),
            n: 3,
          })),
    ],
  };
}
function trades(coin: string, at: number) {
  return Array.from({ length: 12 }, (_, i) => ({
    coin,
    time: at - i * 1300,
    tid: i + 1,
    px: ((prices[coin] ?? 10) + 0.05).toFixed(2),
    sz: (i * 0.1 + 0.2).toFixed(2),
    side: i % 3 ? 'B' : 'A',
    hash: 'synthetic',
  }));
}
function candles(coin: string, interval: string, endTime = Date.now()) {
  const period = periods[interval]!,
    end = Math.floor(endTime / period) * period,
    px = prices[coin] ?? 10;
  return Array.from({ length: 120 }, (_, i) => {
    // A bucket is immutable across HTTP/WS windows, including minute rollovers.
    const t = end - (119 - i) * period,
      bucket = t / period,
      o = px + Math.sin(bucket * 0.03) * 3 + Math.sin(bucket * 0.3) * 1.2,
      c = o + Math.sin(bucket * 1.7) * 0.5;
    return {
      t,
      T: t + period - 1,
      s: coin,
      i: interval,
      o: o.toFixed(2),
      h: (Math.max(o, c) + 0.3).toFixed(2),
      l: (Math.min(o, c) - 0.3).toFixed(2),
      c: c.toFixed(2),
      v: '120.5',
      n: 12,
    };
  });
}
export async function mockTerminal(
  page: Page,
  options: {
    missing?: string[];
    delisted?: string[];
    failMetadata?: boolean;
    emptyCandles?: boolean;
    oneSided?: boolean;
    noTrades?: boolean;
    mode?: string;
    funding?: string | null;
  } = {},
) {
  const requests: ReturnType<typeof parseInfoRequest>[] = [];
  const tradeAt = Date.now();
  let staleBookAt: number | null = null;
  let pauseContexts = false;
  let offline = false;
  let failingXYZ: number | null = null;
  let holdUser: string | null = null;
  const held: (() => void)[] = [];
  const currentBook = (coin: string) => ({
    ...book(coin, options.oneSided),
    time: staleBookAt ?? Date.now(),
  });
  const context = (coin: string) => ({
    ...marketContext(coin),
    ...(options.funding === undefined ? {} : { funding: options.funding }),
  });
  let totalSockets = 0,
    maxSockets = 0;
  const open = new Set<WebSocketRoute>(),
    desired = new Map<WebSocketRoute, Set<string>>();
  const controllers = new Map<
    WebSocketRoute,
    { socket: WebSocketRoute; send(): void; clear(): void }
  >();
  page.once('close', () => {
    for (const controller of controllers.values()) controller.clear();
    controllers.clear();
    for (const resolve of held.splice(0)) resolve();
  });
  await page.route('https://api.hyperliquid.xyz/**', async (route) => {
    expect(route.request().url()).toBe('https://api.hyperliquid.xyz/info');
    const q = parseInfoRequest('info', route.request().postDataJSON());
    requests.push(q);
    if (offline) {
      await route.abort('internetdisconnected');
      return;
    }
    if ('user' in q) {
      if (q.user === holdUser) await new Promise<void>((resolve) => held.push(resolve));
      if (failingXYZ && q.type === 'clearinghouseState' && q.dex === 'xyz') {
        await route.fulfill({ status: failingXYZ, json: {} });
        return;
      }
      await route.fulfill({
        json: accountRaw(
          q,
          options.mode ?? (q.user === fixture.otherUser ? 'unifiedAccount' : 'disabled'),
        ),
      });
      return;
    }
    if (options.failMetadata) {
      await route.fulfill({ status: 502, json: {} });
      return;
    }
    let result: unknown;
    switch (q.type) {
      case 'perpDexs':
        result = synthetic.perpDexs;
        break;
      case 'spotMeta':
        result = synthetic.spotMeta;
        break;
      case 'metaAndAssetCtxs': {
        const meta = structuredClone(synthetic.xyz);
        meta.universe = meta.universe.filter((m) => !options.missing?.includes(m.name));
        for (const m of meta.universe)
          if (options.delisted?.includes(m.name)) Object.assign(m, { isDelisted: true });
        result = [meta, meta.universe.map((m) => context(m.name))];
        break;
      }
      case 'l2Book':
        result = currentBook(q.coin);
        break;
      case 'recentTrades':
        result = options.noTrades ? [] : trades(q.coin, tradeAt);
        break;
      case 'candleSnapshot':
        result = options.emptyCandles ? [] : candles(q.req.coin, q.req.interval, q.req.endTime);
        break;
      default:
        result = [];
    }
    await route.fulfill({ json: result });
  });
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', (socket) => {
    totalSockets++;
    if (offline) {
      socket.close();
      return;
    }
    open.add(socket);
    maxSockets = Math.max(maxSockets, open.size);
    desired.set(socket, new Set());
    const subscriptions = new Map<string, Record<string, unknown>>();
    const send = (channel: string, data: unknown) => socket.send(JSON.stringify({ channel, data }));
    const update = () => {
      for (const s of subscriptions.values()) {
        if (s.type === 'activeAssetCtx' && !pauseContexts)
          send('activeAssetCtx', { coin: s.coin, ctx: context(String(s.coin)) });
        if (s.type === 'l2Book') send('l2Book', currentBook(String(s.coin)));
      }
    };
    const timer = setInterval(update, 1000);
    controllers.set(socket, { socket, send: update, clear: () => clearInterval(timer) });
    socket.onClose(() => {
      clearInterval(timer);
      open.delete(socket);
      desired.delete(socket);
      controllers.delete(socket);
    });
    socket.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      expect(['subscribe', 'unsubscribe', 'ping']).toContain(msg.method);
      if (msg.method === 'ping') {
        send('pong', undefined);
        return;
      }
      const s = msg.subscription,
        key = JSON.stringify(s);
      if ('user' in s) accountSubscriptionSchema.parse(s);
      else quoteSubscriptionSchema.parse(s);
      send(
        'subscriptionResponse',
        'user' in s
          ? { ...msg, subscription: observedAccountAck(accountSubscriptionSchema.parse(s)) }
          : msg,
      );
      if (msg.method === 'unsubscribe') {
        desired.get(socket)?.delete(key);
        subscriptions.delete(key);
        return;
      }
      expect(desired.get(socket)?.has(key)).toBe(false);
      desired.get(socket)?.add(key);
      subscriptions.set(key, s);
      if ('user' in s) {
        if (failingXYZ && s.type === 'clearinghouseState' && s.dex === 'xyz') return;
        if (s.type === 'clearinghouseState')
          send(s.type, {
            user: s.user,
            dex: s.dex,
            clearinghouseState: accountRaw({ type: s.type, user: s.user, dex: s.dex }),
          });
        else if (s.type === 'openOrders')
          send(s.type, {
            user: s.user,
            dex: s.dex,
            orders: s.dex === 'xyz' ? fixture.xyzOrders : [],
          });
        else if (s.type === 'spotState') send(s.type, { user: s.user, spotState: fixture.spot });
        else send(s.type, accountRaw({ type: 'activeAssetData', user: s.user, coin: s.coin }));
      } else {
        if (s.type === 'activeAssetCtx' && !pauseContexts)
          send(s.type, { coin: s.coin, ctx: context(s.coin) });
        if (s.type === 'l2Book') send(s.type, currentBook(s.coin));
        if (s.type === 'trades' && !options.noTrades) send(s.type, trades(s.coin, tradeAt));
        if (s.type === 'candle' && !options.emptyCandles) send(s.type, candles(s.coin, s.interval));
      }
    });
  });
  return {
    requests,
    open,
    desired,
    setOffline(value: boolean) {
      offline = value;
      if (value) for (const socket of open) socket.close();
    },
    failXYZ(status: number | null) {
      failingXYZ = status;
    },
    holdAccounts(user: string) {
      holdUser = user;
    },
    get heldCount() {
      return held.length;
    },
    releaseAccounts() {
      holdUser = null;
      for (const resolve of held.splice(0)) resolve();
    },
    staleBooks(stale: boolean) {
      staleBookAt = stale ? Date.now() - 60_000 : null;
      for (const c of controllers.values()) if (open.has(c.socket)) c.send();
    },
    pauseContexts(paused: boolean) {
      pauseContexts = paused;
      for (const c of controllers.values()) if (open.has(c.socket)) c.send();
    },
    get maxSockets() {
      return maxSockets;
    },
    get totalSockets() {
      return totalSockets;
    },
    drop() {
      for (const s of open) s.close();
    },
  };
}
