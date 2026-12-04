import { afterEach, expect, it, vi } from 'vitest';
import {
  TestnetPublicTransport,
  TestnetAccountTransport,
  awaitSharedRead,
} from '../../packages/execution-client/src/http';
import { TestnetPublicReader } from '../../packages/execution-client/src/reader';
import { TestnetRegistry } from '../../packages/execution-client/src/registry';
import { RateLimitWaitError } from '../../packages/execution-client/src/rate-budget';
import { ReadBatch } from '../../packages/execution-client/src/read-batch';
import { readTradeFacts } from '../../packages/execution-client/src/trading-risk';
import { testnetMetadata } from '../helpers/testnet';
import { syntheticAddress } from '../helpers/signing';
afterEach(() => vi.restoreAllMocks());
it('updates each parallel read wait and clears it only when all waiting reads resume', () => {
  let now = 1000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const notify = vi.fn();
  const batch = new ReadBatch(new AbortController().signal, 8, notify);
  const a = batch.onRateWait!,
    b = batch.onRateWait!;
  a(2000);
  b(5000);
  now += 2000;
  a(0);
  expect(notify).toHaveBeenLastCalledWith(3000);
  b(4500);
  expect(notify).toHaveBeenLastCalledWith(4500);
  b(0);
  expect(notify).toHaveBeenLastCalledWith(0);
});
it('local budget deferral is preserved by stock guards and book reads rather than misreported as market failure', async () => {
  const registry = await TestnetRegistry.create(await testnetMetadata());
  const reader = new TestnetPublicReader(),
    signal = new AbortController().signal;
  const error = new RateLimitWaitError(20_000);
  vi.spyOn(TestnetPublicTransport.prototype, 'request').mockRejectedValue(error);
  const market = registry.resolve({ network: 'testnet', dex: 'xyz', coin: 'xyz:NVDA' });
  await expect(reader.readXyzOpening(registry, market.reference, signal)).rejects.toBe(error);
  await expect(reader.readXyzSnapshots(signal, new ReadBatch(signal))).rejects.toBe(error);
  vi.spyOn(reader, 'loadTradingRegistry').mockResolvedValue(registry);
  vi.spyOn(reader, 'readBookForCoin').mockRejectedValue(error);
  vi.spyOn(TestnetAccountTransport.prototype, 'request').mockRejectedValue(error);
  await expect(
    readTradeFacts(
      {
        account: syntheticAddress,
        walletId: 'test',
        chainId: '0x38',
        isCurrent: () => true,
        onInvalidate: () => () => {},
        provider: { request: async () => [] },
      },
      'BTC',
      { side: 'buy', price: '58000', quantity: '0.0002', reduceOnly: false },
      reader,
      signal,
      new ReadBatch(signal),
    ),
  ).rejects.toBe(error);
});
it('one display caller leaving does not cancel a shared read or another subscriber', async () => {
  let resolve!: (n: number) => void;
  const read = new Promise<number>((r) => {
    resolve = r;
  });
  const a = new AbortController(),
    b = new AbortController();
  const one = awaitSharedRead(read, a.signal),
    two = awaitSharedRead(read, b.signal);
  const checked = expect(one).rejects.toMatchObject({ name: 'AbortError' });
  a.abort();
  await checked;
  resolve(17);
  await expect(two).resolves.toBe(17);
});
