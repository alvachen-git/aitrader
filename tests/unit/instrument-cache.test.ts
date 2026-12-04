import { afterEach, expect, it, vi } from 'vitest';
import { TestnetPublicReader } from '../../packages/execution-client/src/reader';
import { TestnetRegistry } from '../../packages/execution-client/src/registry';
import { testnetMetadata } from '../helpers/testnet';
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it('execution instrument metadata expires after 60 seconds and cannot serve stale on read failure', async () => {
  const now = Date.now(),
    reader = new TestnetPublicReader();
  const metadata = await testnetMetadata();
  const registry = await TestnetRegistry.create(
    metadata.map((s) => ({ ...s, receivedAtMs: now, startedAtMs: now })),
  );
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const read = vi.spyOn(reader, 'loadRegistry').mockResolvedValue(registry);
  await reader.loadTradingRegistry();
  vi.setSystemTime(now + 59999);
  await reader.loadTradingRegistry();
  expect(read).toHaveBeenCalledTimes(1);
  read.mockRejectedValue(new Error('network down'));
  vi.setSystemTime(now + 60000);
  await expect(reader.loadTradingRegistry()).rejects.toThrow('network down');
  expect(read).toHaveBeenCalledTimes(2);
});
it('aborted/invalidation reads cannot seed the next operation; ordinary registry reads remain fresh', async () => {
  const reader = new TestnetPublicReader();
  const registry = await TestnetRegistry.create(await testnetMetadata());
  let finish!: (v: TestnetRegistry) => void;
  const read = vi
    .spyOn(reader, 'loadRegistry')
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    )
    .mockResolvedValue(registry);
  const first = reader.loadTradingRegistry();
  reader.invalidateTradingRegistry();
  finish(registry);
  await first;
  await reader.loadTradingRegistry();
  expect(read).toHaveBeenCalledTimes(2);
  const abort = new AbortController();
  abort.abort();
  await expect(reader.loadTradingRegistry(abort.signal)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(2);
});
