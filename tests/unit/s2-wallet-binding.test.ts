import { expect, it, vi } from 'vitest';
import {
  WalletController,
  type InjectedProvider,
} from '../../packages/execution-client/src/wallet/controller';
class Provider implements InjectedProvider {
  events = new Map<string, Set<(...args: unknown[]) => void>>();
  request = vi.fn(async ({ method }: { method: string }) =>
    method === 'eth_chainId' ? '0x38' : ['0x' + 'a'.repeat(40)],
  );
  on(event: string, listener: (...args: unknown[]) => void) {
    const set = this.events.get(event) ?? new Set();
    set.add(listener);
    this.events.set(event, set);
  }
  removeListener(event: string, listener: (...args: unknown[]) => void) {
    this.events.get(event)?.delete(listener);
  }
  emit(event: string, value?: unknown) {
    for (const listener of this.events.get(event) ?? []) listener(value);
  }
}
it('discovers multiple EIP-6963 providers without permissions and binds only the chosen one', async () => {
  const controller = new WalletController(),
    target = new EventTarget();
  controller.start(target);
  const a = new Provider(),
    b = new Provider();
  for (const [provider, id] of [
    [a, '1'],
    [b, '2'],
  ] as const)
    target.dispatchEvent(
      new CustomEvent('eip6963:announceProvider', {
        detail: {
          info: {
            uuid: `${id.repeat(8)}-${id.repeat(4)}-4${id.repeat(3)}-8${id.repeat(3)}-${id.repeat(12)}`,
            name: 'Synthetic ' + id,
            rdns: 'test.invalid',
            icon:
              id === '1' ? 'data:image/png;base64,aGVsbG8=' : 'https://tracker.invalid/logo.png',
          },
          provider,
        },
      }),
    );
  expect(controller.getSnapshot().choices).toHaveLength(2);
  expect(controller.getSnapshot().choices[0]!.icon).toBe('data:image/png;base64,aGVsbG8=');
  expect(controller.getSnapshot().choices[1]!.icon).toBeUndefined();
  expect(a.request).not.toHaveBeenCalled();
  expect(b.request).not.toHaveBeenCalled();
  expect(() => controller.signingBinding()).toThrow('WALLET_NOT_CONNECTED');
  await controller.connect(controller.getSnapshot().choices[1]!.id);
  const binding = controller.signingBinding();
  expect(binding.provider).toBe(b);
  expect(binding.isCurrent()).toBe(true);
  expect(a.request).not.toHaveBeenCalled();
  const changed = vi.fn();
  const stop = binding.onInvalidate(changed);
  await controller.connect(controller.getSnapshot().choices[0]!.id);
  expect(binding.isCurrent()).toBe(false);
  expect(changed).toHaveBeenCalled();
  expect(controller.signingBinding().provider).toBe(a);
  stop();
  controller.dispose();
});
it.each(['accountsChanged', 'chainChanged', 'disconnect', 'dispose'])(
  'invalidates signing binding on %s including change-and-back',
  async (event) => {
    const controller = new WalletController(),
      provider = new Provider();
    controller.start(new EventTarget(), undefined, provider);
    await controller.connect('binance-injected');
    const binding = controller.signingBinding(),
      changed = vi.fn();
    binding.onInvalidate(changed);
    if (event === 'dispose') controller.dispose();
    else provider.emit(event, event === 'accountsChanged' ? ['0x' + 'b'.repeat(40)] : '0x1');
    expect(binding.isCurrent()).toBe(false);
    expect(changed).toHaveBeenCalled();
    provider.emit('accountsChanged', ['0x' + 'a'.repeat(40)]);
    expect(binding.isCurrent()).toBe(false);
    controller.dispose();
  },
);
