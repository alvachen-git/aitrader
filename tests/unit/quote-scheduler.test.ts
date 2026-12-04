import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  PublicRequestScheduler,
  requestWeight,
  reconnectDelay,
} from '../../packages/hyperliquid-adapter/src/quotes/scheduler';
import {
  snapshot,
  rawFor,
  fakeReader,
  deferred,
  NOW,
  trade,
  candle,
  flush,
} from '../helpers/quotes';
import type { PublicSnapshot } from '../../packages/hyperliquid-adapter/src/public-reader';

const schedulers: PublicRequestScheduler[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  schedulers.forEach((item) => item.dispose());
  schedulers.length = 0;
  vi.useRealTimers();
});
function scheduler(reader = fakeReader(), options = {}) {
  const value = new PublicRequestScheduler(reader, options);
  schedulers.push(value);
  return value;
}

it('uses official base weights and conservative response-size surcharges', () => {
  expect(requestWeight({ type: 'l2Book', coin: 'xyz:NVDA' })).toBe(2);
  const request = { type: 'recentTrades', coin: 'xyz:NVDA' } as const;
  expect(
    requestWeight(
      request,
      snapshot(
        request,
        Array.from({ length: 41 }, (_, i) => trade('xyz:NVDA', NOW, i)),
      ),
    ),
  ).toBe(23);
  const candles = {
    type: 'candleSnapshot',
    req: { coin: 'xyz:NVDA', interval: '1m', startTime: 0, endTime: NOW },
  } as const;
  expect(
    requestWeight(
      candles,
      snapshot(
        candles,
        Array.from({ length: 61 }, () => candle()),
      ),
    ),
  ).toBe(22);
});
it('coalesces in-flight requests and isolates each consumer cancellation', async () => {
  const reader = fakeReader();
  const response = deferred<PublicSnapshot>();
  reader.request.mockReturnValue(response.promise);
  const queue = scheduler(reader);
  const controller = new AbortController();
  const a = queue.request({ type: 'perpDexs' }, controller.signal);
  const b = queue.request({ type: 'perpDexs' });
  const aborted = expect(a).rejects.toMatchObject({ name: 'AbortError' });
  await flush();
  controller.abort();
  await aborted;
  expect(reader.request).toHaveBeenCalledTimes(1);
  expect(reader.request.mock.calls[0]?.[1]?.aborted).toBe(false);
  response.resolve(snapshot({ type: 'perpDexs' }, rawFor({ type: 'perpDexs' })));
  await b;
  expect(queue.metrics.pending).toBe(0);
});
it('cancels an abandoned job and permits a new request with the same key', async () => {
  const reader = fakeReader();
  reader.request.mockImplementationOnce(
    (_request, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
  );
  const queue = scheduler(reader);
  const controller = new AbortController();
  const promise = queue.request({ type: 'perpDexs' }, controller.signal);
  const aborted = expect(promise).rejects.toThrow();
  await flush();
  controller.abort();
  await aborted;
  await queue.request({ type: 'perpDexs' });
  expect(reader.request).toHaveBeenCalledTimes(2);
});
it('waits for a rolling budget instead of issuing a burst beyond it', async () => {
  const reader = fakeReader();
  const queue = scheduler(reader, { budgetPerMinute: 20 });
  await queue.request({ type: 'perpDexs' });
  const next = queue.request({ type: 'spotMeta' });
  await flush();
  expect(reader.request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_001);
  await next;
  expect(reader.request).toHaveBeenCalledTimes(2);
  expect(queue.metrics.totalWeight).toBe(40);
});
it('reserves response-dependent weight before dispatch and refunds unused reservation', async () => {
  const reader = fakeReader();
  const queue = scheduler(reader, { budgetPerMinute: 120 });
  await queue.request({ type: 'perpDexs' });
  const promise = queue.request({ type: 'recentTrades', coin: 'xyz:NVDA' });
  await flush();
  expect(reader.request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_001);
  await promise;
  expect(queue.metrics.rollingMinuteWeight).toBe(21);
  const small = scheduler(fakeReader(), { budgetPerMinute: 20 });
  await expect(small.request({ type: 'recentTrades', coin: 'xyz:NVDA' })).rejects.toThrow(
    'REQUEST_EXCEEDS_PAGE_BUDGET',
  );
});
it.each([429, 503, 'TimeoutError'])('bounds retry and backs off on %s', async (failure) => {
  const reader = fakeReader();
  reader.request.mockRejectedValueOnce(
    typeof failure === 'number'
      ? Object.assign(new Error('failed'), { status: failure })
      : Object.assign(new Error('timeout'), { name: failure }),
  );
  const queue = scheduler(reader, { random: () => 0.5 });
  const promise = queue.request({ type: 'perpDexs' });
  await flush();
  expect(reader.request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(999);
  expect(reader.request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await promise;
  expect(queue.metrics.retries).toBe(1);
});
it('does not retry schema violations and stops after the configured retry count', async () => {
  const reader = fakeReader();
  reader.request.mockRejectedValueOnce(new Error('INVALID_PUBLIC_RESPONSE'));
  const queue = scheduler(reader);
  await expect(queue.request({ type: 'perpDexs' })).rejects.toThrow();
  expect(reader.request).toHaveBeenCalledTimes(1);
  reader.request.mockRejectedValue(Object.assign(new Error('limited'), { status: 429 }));
  const failed = expect(queue.request({ type: 'spotMeta' })).rejects.toThrow('limited');
  await flush();
  await vi.advanceTimersByTimeAsync(10_000);
  await failed;
  expect(reader.request).toHaveBeenCalledTimes(4);
});
it('clamps jitter to thirty seconds and follows the configured exponential sequence', () => {
  expect([0, 1, 2, 3, 4, 5, 6].map((n) => reconnectDelay(n, () => 0.5))).toEqual([
    1000, 2000, 4000, 8000, 16000, 30000, 30000,
  ]);
  expect(reconnectDelay(100, () => 1)).toBe(30000);
  expect(reconnectDelay(0, () => 0)).toBe(800);
});
it('cancels budget waits and never invokes the reader after disposal', async () => {
  const reader = fakeReader();
  const queue = scheduler(reader, { budgetPerMinute: 20 });
  await queue.request({ type: 'perpDexs' });
  const stopped = expect(queue.request({ type: 'spotMeta' })).rejects.toThrow();
  await flush();
  queue.dispose();
  await stopped;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(reader.request).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
