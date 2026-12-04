import { afterEach, expect, it, vi } from 'vitest';
import { awaitWalletRead } from '../../packages/execution-client/src/wallet/policy';
afterEach(() => vi.useRealTimers());
it('a silent wallet read times out without waiting indefinitely', async () => {
  vi.useFakeTimers();
  const pending = awaitWalletRead(() => new Promise(() => {}), new AbortController().signal);
  const rejected = expect(pending).rejects.toThrow('WALLET_CHECK_TIMEOUT');
  await vi.advanceTimersByTimeAsync(8_000);
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
});
it('queue removal interrupts a pending wallet read; a late provider reply cannot resume it', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  let resolve!: (v: string) => void;
  const pending = awaitWalletRead(
    () =>
      new Promise<string>((r) => {
        resolve = r;
      }),
    controller.signal,
  );
  const rejected = expect(pending).rejects.toThrow('QUEUE_REMOVED');
  controller.abort(new Error('QUEUE_REMOVED'));
  await rejected;
  resolve('late response');
  await Promise.resolve();
  expect(vi.getTimerCount()).toBe(0);
});
it('an already invalidated wallet does not get a new read request', async () => {
  const controller = new AbortController();
  controller.abort(new Error('SIGNING_CONTEXT_CHANGED'));
  const read = vi.fn(async () => []);
  await expect(awaitWalletRead(read, controller.signal)).rejects.toThrow('SIGNING_CONTEXT_CHANGED');
  expect(read).not.toHaveBeenCalled();
});
