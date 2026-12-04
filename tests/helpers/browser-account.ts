import { expect, type Page } from '@playwright/test';
import { observedAccountAck } from './account-ack';
import { accountRaw, fixture } from './account-data';
import { parseAccountRequest } from '../../packages/hyperliquid-adapter/src/account/schema';
import { accountSubscriptionSchema } from '../../packages/hyperliquid-adapter/src/account/protocol';

export async function mockWallet(page: Page) {
  await page.addInitScript(
    ({ user, otherUser }) => {
      const calls: { wallet: string; method: string }[] = [];
      const providers: Record<
        string,
        { address: string; reject: boolean; events: Map<string, Set<(value: unknown) => void>> }
      > = {};
      const announce = () => {
        for (const [id, name] of [
          ['11111111-1111-4111-8111-111111111111', 'MetaMask'],
          ['22222222-2222-4222-8222-222222222222', 'Rabby'],
        ]) {
          const state = (providers[name!] ??= {
            address: name === 'MetaMask' ? user : otherUser,
            reject: false,
            events: new Map(),
          });
          const provider = {
            request: async ({ method }: { method: string }) => {
              calls.push({ wallet: name!, method });
              if (!['eth_requestAccounts', 'eth_accounts', 'eth_chainId'].includes(method))
                throw new Error('Forbidden wallet method');
              if (method === 'eth_requestAccounts' && state.reject) {
                state.reject = false;
                throw { code: 4001 };
              }
              return method === 'eth_chainId' ? '0x1' : [state.address];
            },
            on: (event: string, callback: (v: unknown) => void) => {
              const set = state.events.get(event) ?? new Set();
              set.add(callback);
              state.events.set(event, set);
            },
            removeListener: (event: string, callback: (v: unknown) => void) => {
              state.events.get(event)?.delete(callback);
            },
          };
          window.dispatchEvent(
            new CustomEvent('eip6963:announceProvider', {
              detail: { info: { uuid: id, name, rdns: name!.toLowerCase() + '.io' }, provider },
            }),
          );
        }
      };
      Object.assign(window, {
        walletTest: {
          calls,
          change: (wallet: string, address: string) => {
            const s = providers[wallet]!;
            s.address = address;
            for (const fn of s.events.get('accountsChanged') ?? []) fn(address ? [address] : []);
          },
          reject: (wallet: string) => {
            providers[wallet]!.reject = true;
          },
        },
      });
      window.addEventListener('eip6963:requestProvider', announce);
    },
    { user: fixture.user, otherUser: fixture.otherUser },
  );
}
export async function mockAccount(page: Page, options: { mode?: string; failXYZ?: boolean } = {}) {
  const requests: unknown[] = [];
  await page.route('https://api.hyperliquid.xyz/**', async (route) => {
    expect(route.request().url()).toBe('https://api.hyperliquid.xyz/info');
    const query = parseAccountRequest(route.request().postDataJSON());
    requests.push(query);
    if (options.failXYZ && query.type === 'clearinghouseState' && query.dex === 'xyz') {
      await route.fulfill({ status: 503, json: {} });
      return;
    }
    await route.fulfill({
      json: accountRaw(
        query,
        options.mode ?? (query.user === fixture.user ? 'disabled' : 'unifiedAccount'),
      ),
    });
  });
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', (socket) => {
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      expect(['subscribe', 'unsubscribe', 'ping']).toContain(message.method);
      if (message.method === 'ping') {
        socket.send(JSON.stringify({ channel: 'pong' }));
        return;
      }
      const s = accountSubscriptionSchema.parse(message.subscription);
      socket.send(
        JSON.stringify({
          channel: 'subscriptionResponse',
          data: { ...message, subscription: observedAccountAck(s) },
        }),
      );
      if (message.method !== 'subscribe') return;
      if (options.failXYZ && s.type === 'clearinghouseState' && s.dex === 'xyz') return;
      const data =
        s.type === 'spotState'
          ? { user: s.user, spotState: fixture.spot }
          : s.type === 'clearinghouseState'
            ? {
                user: s.user,
                dex: s.dex,
                clearinghouseState: accountRaw({ type: s.type, user: s.user, dex: s.dex }),
              }
            : s.type === 'openOrders'
              ? { user: s.user, dex: s.dex, orders: s.dex === 'xyz' ? fixture.xyzOrders : [] }
              : accountRaw({ type: 'activeAssetData', user: s.user, coin: s.coin });
      socket.send(JSON.stringify({ channel: s.type, data }));
    });
  });
  return requests;
}
