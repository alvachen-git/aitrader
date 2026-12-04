import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WalletController,
  type InjectedProvider,
} from '../../packages/hyperliquid-adapter/src/wallet/controller';
import { fixture } from '../helpers/accounts';
import { deferred, flush } from '../helpers/quotes';
class Provider implements InjectedProvider {
  events = new Map<string, Set<(...args: unknown[]) => void>>();
  request = vi
    .fn<InjectedProvider['request']>()
    .mockImplementation(async ({ method }) => (method === 'eth_chainId' ? '0x1' : [fixture.user]));
  on(event: string, listener: (...args: unknown[]) => void) {
    const set = this.events.get(event) ?? new Set();
    set.add(listener);
    this.events.set(event, set);
  }
  removeListener(event: string, listener: (...args: unknown[]) => void) {
    this.events.get(event)?.delete(listener);
  }
  emit(event: string, ...args: unknown[]) {
    for (const fn of this.events.get(event) ?? []) fn(...args);
  }
}
let controllers: WalletController[] = [];
function setup() {
  const controller = new WalletController(),
    target = new EventTarget();
  controllers.push(controller);
  controller.start(target);
  const a = new Provider(),
    b = new Provider();
  const announce = (provider: Provider, id: string, name: string) =>
    target.dispatchEvent(
      new CustomEvent('eip6963:announceProvider', {
        detail: {
          info: {
            uuid: id,
            name,
            rdns: name.toLowerCase() + '.io',
            icon: 'data:image/svg+xml,<svg onload=bad()>',
          },
          provider,
        },
      }),
    );
  announce(a, '11111111-1111-4111-8111-111111111111', 'MetaMask');
  announce(b, '22222222-2222-4222-8222-222222222222', 'Rabby');
  return {
    controller,
    a,
    b,
    target,
    announce,
    first: controller.getSnapshot().choices[0]!.id,
    second: controller.getSnapshot().choices[1]!.id,
  };
}
beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => {
  for (const c of controllers) c.dispose();
  controllers = [];
  vi.useRealTimers();
});
describe('explicit read-only wallet discovery and lifecycle', () => {
  it('cancels its timeout immediately when disposed during a wallet prompt', async () => {
    const { controller, a, first } = setup();
    a.request.mockReturnValue(new Promise(() => {}));
    const pending = controller.connect(first);
    controller.dispose();
    await pending;
    expect(vi.getTimerCount()).toBe(0);
    expect(controller.getSnapshot().address).toBe(null);
  });
  it('discovers multiple providers without calling either or keeping icon HTML', () => {
    const { controller, a, b } = setup();
    expect(controller.getSnapshot().choices).toHaveLength(2);
    expect(a.request).not.toHaveBeenCalled();
    expect(b.request).not.toHaveBeenCalled();
    expect(controller.getSnapshot().choices[0]).not.toHaveProperty('icon');
  });
  it('connects only the selected provider with read methods', async () => {
    const { controller, a, b, second } = setup();
    await controller.connect(second);
    expect(a.request).not.toHaveBeenCalled();
    expect(b.request.mock.calls.map(([r]) => r.method)).toEqual([
      'eth_requestAccounts',
      'eth_chainId',
    ]);
    expect(controller.getSnapshot()).toMatchObject({
      status: 'connected',
      address: fixture.user,
      chainId: '0x1',
    });
  });
  it('recovers from permission rejection and a pending extension request', async () => {
    const { controller, a, first } = setup();
    a.request.mockRejectedValueOnce({ code: 4001 });
    await controller.connect(first);
    expect(controller.getSnapshot()).toMatchObject({ address: null, error: 'CONNECTION_REJECTED' });
    a.request.mockRejectedValueOnce({ code: -32002 });
    await controller.connect(first);
    expect(controller.getSnapshot().error).toBe('WALLET_REQUEST_PENDING');
    await controller.connect(first);
    expect(controller.getSnapshot().address).toBe(fixture.user);
  });
  it('clears local address and ignores a late connect result after disconnect', async () => {
    const { controller, a, first } = setup();
    const late = deferred<unknown>();
    a.request.mockReturnValueOnce(late.promise);
    const connect = controller.connect(first);
    controller.disconnect();
    late.resolve([fixture.user]);
    await connect;
    expect(controller.getSnapshot().address).toBe(null);
    expect(a.request).toHaveBeenCalledTimes(1);
  });
  it('does not overwrite a new provider or accountsChanged with an old permission response', async () => {
    const { controller, a, b, first, second } = setup();
    const late = deferred<unknown>();
    a.request.mockReturnValueOnce(late.promise);
    const connect = controller.connect(first);
    b.request.mockImplementation(async ({ method }) =>
      method === 'eth_chainId' ? '0x99' : [fixture.otherUser],
    );
    await controller.connect(second);
    late.resolve([fixture.user]);
    await connect;
    expect(controller.getSnapshot()).toMatchObject({
      address: fixture.otherUser,
      providerId: second,
      chainId: '0x99',
    });
  });
  it('honors accountsChanged over a late result in the same provider generation', async () => {
    const { controller, a, first } = setup();
    const late = deferred<unknown>();
    a.request.mockReturnValueOnce(late.promise);
    const connect = controller.connect(first);
    a.emit('accountsChanged', [fixture.otherUser]);
    late.resolve([fixture.user]);
    await connect;
    expect(controller.getSnapshot().address).toBe(fixture.otherUser);
  });
  it('clears for empty/invalid addresses and provider disconnect', async () => {
    const { controller, a, first } = setup();
    await controller.connect(first);
    a.emit('accountsChanged', []);
    expect(controller.getSnapshot().address).toBe(null);
    await controller.connect(first);
    a.emit('accountsChanged', ['bad']);
    expect(controller.getSnapshot()).toMatchObject({ address: null, status: 'error' });
    await controller.connect(first);
    a.emit('disconnect', { code: 4900 });
    expect(controller.getSnapshot().address).toBe(null);
  });
  it('rechecks eth_accounts on foreground and chain changes without signing or switching chain', async () => {
    const { controller, a, first } = setup();
    await controller.connect(first);
    a.request.mockResolvedValue([fixture.otherUser]);
    a.emit('chainChanged', '0xa4b1');
    await flush();
    expect(controller.getSnapshot()).toMatchObject({
      address: fixture.otherUser,
      chainId: '0xa4b1',
    });
    expect(a.request.mock.calls.map(([r]) => r.method)).toEqual([
      'eth_requestAccounts',
      'eth_chainId',
      'eth_accounts',
    ]);
  });
  it('bounds a non-responsive wallet and removes all event listeners on dispose', async () => {
    const { controller, a, first } = setup();
    a.request.mockReturnValue(new Promise(() => {}));
    const pending = controller.connect(first);
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(controller.getSnapshot()).toMatchObject({ status: 'error', address: null });
    controller.dispose();
    expect([...a.events.values()].every((set) => !set.size)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('deduplicates announcements and supports explicit legacy selection', async () => {
    const { controller, a, announce } = setup();
    announce(a, '33333333-3333-4333-8333-333333333333', 'Other');
    expect(controller.getSnapshot().choices).toHaveLength(2);
    const legacy = new WalletController();
    controllers.push(legacy);
    legacy.start(new EventTarget(), a);
    expect(a.request).not.toHaveBeenCalled();
    await legacy.connect('legacy-0');
    expect(legacy.getSnapshot().address).toBe(fixture.user);
  });
});

describe('Binance extension and remote connections', () => {
  it('discovers the dedicated Binance namespace without confusing MetaMask or duplicating EIP-6963', async () => {
    const controller = new WalletController();
    controllers.push(controller);
    const binance = new Provider(),
      other = new Provider();
    controller.start(new EventTarget(), other, binance);
    expect(controller.getSnapshot().choices.map((c) => c.id)).toEqual([
      'binance-injected',
      'legacy-0',
    ]);
    expect(binance.request).not.toHaveBeenCalled();
    await controller.connect('binance-injected');
    expect(binance.request).toHaveBeenCalledTimes(2);
    expect(other.request).not.toHaveBeenCalled();
    const second = new WalletController(),
      target = new EventTarget();
    controllers.push(second);
    target.addEventListener('eip6963:requestProvider', () =>
      target.dispatchEvent(
        new CustomEvent('eip6963:announceProvider', {
          detail: {
            info: {
              uuid: '33333333-3333-4333-8333-333333333333',
              name: 'Binance Wallet',
              rdns: 'com.binance.wallet',
            },
            provider: binance,
          },
        }),
      ),
    );
    second.start(target, binance, binance);
    expect(second.getSnapshot().choices).toHaveLength(1);
  });
  it('gives QR time to scan, releases on cancellation, and ignores a late approval', async () => {
    const { controller } = setup();
    const qr = new Provider(),
      late = deferred<unknown>(),
      release = vi.fn();
    qr.request.mockReturnValue(late.promise);
    controller.addRemoteWallet({ id: 'qr', name: 'Binance QR', rdns: '' }, qr, release);
    const pending = controller.connect('qr');
    await vi.advanceTimersByTimeAsync(16_000);
    expect(controller.getSnapshot().status).toBe('connecting');
    controller.disconnect();
    await pending;
    late.resolve([fixture.user]);
    await flush();
    expect(controller.getSnapshot().address).toBeNull();
    expect(release).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([100001, 100002, 300001])(
    'releases rejected SDK sessions (%s) and allows retry',
    async (code) => {
      const { controller } = setup();
      const qr = new Provider(),
        release = vi.fn();
      controller.addRemoteWallet({ id: 'qr', name: 'Binance QR', rdns: '' }, qr, release);
      qr.request.mockRejectedValueOnce({ code });
      await controller.connect('qr');
      expect(controller.getSnapshot().status).toBe('error');
      expect(release).toHaveBeenCalledTimes(1);
      await controller.connect('qr');
      expect(controller.getSnapshot().address).toBe(fixture.user);
      controller.dispose();
      expect(release).toHaveBeenCalledTimes(2);
    },
  );
  it('ends a QR session on timeout and when switching to an extension', async () => {
    const { controller, first } = setup();
    const qr = new Provider(),
      release = vi.fn();
    controller.addRemoteWallet({ id: 'qr', name: 'Binance QR', rdns: '' }, qr, release);
    qr.request.mockReturnValueOnce(new Promise(() => {}));
    const pending = controller.connect('qr');
    await vi.advanceTimersByTimeAsync(180_000);
    await pending;
    expect(controller.getSnapshot().status).toBe('error');
    expect(release).toHaveBeenCalledTimes(1);
    await controller.connect('qr');
    await controller.connect(first);
    expect(release).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().providerId).toBe(first);
  });
});

it('releases QR transport for an empty or invalid account event', async () => {
  const { controller } = setup();
  const qr = new Provider(),
    release = vi.fn();
  controller.addRemoteWallet({ id: 'qr', name: 'QR', rdns: '' }, qr, release);
  await controller.connect('qr');
  qr.emit('accountsChanged', []);
  expect(release).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot().address).toBeNull();
  await controller.connect('qr');
  qr.emit('accountsChanged', ['invalid']);
  expect(release).toHaveBeenCalledTimes(2);
  expect(controller.getSnapshot().error).toBe('INVALID_WALLET_ACCOUNTS');
});
