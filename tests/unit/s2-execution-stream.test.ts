import { RateLimitWaitError } from '../../packages/execution-client/src/rate-budget';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  TestnetExecutionStream,
  TESTNET_EXECUTION_WS_URL,
} from '../../packages/execution-client/src/execution-stream';

const user = '0x' + 'a'.repeat(40);
class Socket extends EventTarget {
  readyState = 0;
  respondToPing = true;
  sent: { method: string; subscription?: object }[] = [];
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
    if (this.respondToPing && JSON.parse(raw).method === 'ping') this.message({ channel: 'pong' });
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  message(frame: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  ack(type: string, account = user) {
    this.message({
      channel: 'subscriptionResponse',
      data: { method: 'subscribe', subscription: { type, user: account } },
    });
  }
}
const order = (status = 'open', timestamp = 100, oid = 7) => ({
  channel: 'orderUpdates',
  data: [
    {
      order: {
        coin: 'xyz:NVDA',
        side: 'B',
        limitPx: '200',
        sz: '1',
        origSz: '1',
        oid,
        timestamp: 1,
      },
      status,
      statusTimestamp: timestamp,
    },
  ],
});
const fill = {
  coin: 'xyz:NVDA',
  px: '200',
  sz: '0.5',
  side: 'B',
  time: 100,
  startPosition: '0',
  dir: 'Open Long',
  closedPnl: '0',
  hash: 'synthetic',
  oid: 7,
  crossed: false,
  fee: '-0.01',
  tid: 9,
  feeToken: 'USDC',
};
function setup() {
  const sockets: Socket[] = [];
  const factory = vi.fn((url: string) => {
    expect(url).toBe(TESTNET_EXECUTION_WS_URL);
    const s = new Socket();
    sockets.push(s);
    return s as unknown as WebSocket;
  });
  const synchronize = vi.fn(
    async (
      signal: AbortSignal,
      request: { orderIds: readonly number[]; force: boolean },
    ): Promise<{ value: number; complete: boolean; more: boolean; retryAfterMs?: number }> => {
      signal.throwIfAborted();
      expect(request.orderIds.every(Number.isSafeInteger)).toBe(true);
      return { value: 1, complete: true, more: false };
    },
  );
  const publish = vi.fn();
  const stream = new TestnetExecutionStream(
    user.toUpperCase().replace('0X', '0x'),
    synchronize,
    publish,
    factory,
    () => 0.5,
  );
  stream.start();
  const socket = sockets[0]!;
  socket.open();
  return { stream, socket, sockets, synchronize, publish, factory };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
it('a hidden tab keeps push identities but defers REST until visible without claiming LIVE', async () => {
  const h = setup();
  h.stream.setHidden(true);
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  h.socket.message(order('filled', 100, 42));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.synchronize).not.toHaveBeenCalled();
  expect(h.publish.mock.lastCall?.[0].phase).not.toBe('live');
  expect(h.socket.sent.filter((r) => r.method === 'ping').length).toBeGreaterThan(0);
  h.stream.setHidden(false);
  await vi.advanceTimersByTimeAsync(150);
  expect(h.synchronize).toHaveBeenCalledTimes(1);
  expect(h.synchronize.mock.lastCall?.[1]).toEqual({ orderIds: [42], force: true });
  expect(h.publish.mock.lastCall?.[0].phase).toBe('live');
  h.stream.close();
});

it('requires two scoped subscriptions and a REST reconciliation before LIVE; sends only reads and ping', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  await vi.advanceTimersByTimeAsync(150);
  expect(h.publish.mock.lastCall?.[0]).toMatchObject({ phase: 'degraded', acknowledgements: 1 });
  h.socket.ack('userFills');
  await vi.advanceTimersByTimeAsync(8000);
  expect(h.publish.mock.lastCall?.[0]).toMatchObject({ phase: 'live', acknowledgements: 2 });
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.socket.sent).toEqual([
    { method: 'subscribe', subscription: { type: 'orderUpdates', user } },
    { method: 'subscribe', subscription: { type: 'userFills', user, aggregateByTime: false } },
    { method: 'ping' },
    { method: 'ping' },
  ]);
  h.stream.close();
});
it('coalesces bursts, deduplicates repeated frames and preserves full order identity', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  await vi.advanceTimersByTimeAsync(150);
  h.socket.message(order());
  h.socket.message(order());
  h.socket.message(order('filled', 101));
  await vi.advanceTimersByTimeAsync(8000);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  expect(h.synchronize.mock.lastCall?.[1]).toEqual({ orderIds: [7], force: false });
  h.socket.message(order('filled', 101));
  await vi.advanceTimersByTimeAsync(3500);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  // An older status is only a hint to query current REST truth, never applied directly.
  h.socket.message(order('open', 99));
  await vi.advanceTimersByTimeAsync(4500);
  expect(h.synchronize).toHaveBeenCalledTimes(3);
  h.stream.close();
});
it('handles empty snapshots, replayed fills and amended fee evidence without additive state', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  await vi.advanceTimersByTimeAsync(150);
  h.socket.message({ channel: 'userFills', data: { user, isSnapshot: true, fills: [] } });
  await vi.advanceTimersByTimeAsync(8000);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  h.socket.message({ channel: 'userFills', data: { user, fills: [fill, fill] } });
  await vi.advanceTimersByTimeAsync(8000);
  expect(h.synchronize.mock.lastCall?.[1].orderIds).toEqual([7]);
  h.socket.message({ channel: 'userFills', data: { user, fills: [fill] } });
  await vi.advanceTimersByTimeAsync(150);
  expect(h.synchronize).toHaveBeenCalledTimes(3);
  h.socket.message({ channel: 'userFills', data: { user, fills: [{ ...fill, fee: '-0.02' }] } });
  await vi.advanceTimersByTimeAsync(7850);
  expect(h.synchronize).toHaveBeenCalledTimes(4);
  h.stream.close();
});
it.each([
  { channel: 'userFills', data: { user: '0x' + 'b'.repeat(40), fills: [fill] } },
  { channel: 'orderUpdates', data: [{ invalid: true }] },
  { channel: 'error', data: 'denied' },
  {
    channel: 'subscriptionResponse',
    data: { method: 'subscribe', subscription: { type: 'userFills', user, aggregateByTime: true } },
  },
])('rejects malformed or mis-scoped streams and fences late old-socket frames', async (frame) => {
  const h = setup();
  h.socket.message(frame);
  expect(h.publish.mock.lastCall?.[0]).toMatchObject({
    phase: 'reconnecting',
    reason: 'INVALID_STREAM_FRAME',
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(h.sockets).toHaveLength(2);
  const n = h.publish.mock.calls.length;
  h.socket.message(order());
  h.socket.ack('orderUpdates');
  expect(h.publish).toHaveBeenCalledTimes(n);
  h.stream.close();
});
it('times out missing subscription acknowledgements and silent connections', async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(h.publish.mock.lastCall?.[0].reason).toBe('SUBSCRIPTION_TIMEOUT');
  await vi.advanceTimersByTimeAsync(1000);
  h.sockets[1]!.open();
  h.sockets[1]!.respondToPing = false;
  h.sockets[1]!.ack('orderUpdates');
  h.sockets[1]!.ack('userFills');
  await vi.advanceTimersByTimeAsync(49_000);
  expect(h.publish.mock.calls.some(([s]) => s.reason === 'HEARTBEAT_TIMEOUT')).toBe(true);
  h.stream.close();
});
it('reconciles every 30 seconds even with healthy pongs and no order events', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  await vi.advanceTimersByTimeAsync(150);
  for (let i = 0; i < 6; i++) {
    h.socket.message({ channel: 'pong' });
    await vi.advanceTimersByTimeAsync(5000);
  }
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  expect(h.synchronize.mock.lastCall?.[1].force).toBe(true);
  h.stream.close();
});
it('serializes recovery and drains bounded continuation batches', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  let finish!: (result: { value: number; complete: boolean; more: boolean }) => void;
  h.synchronize.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(150);
  h.socket.message(order());
  await vi.advanceTimersByTimeAsync(9000);
  expect(h.synchronize).toHaveBeenCalledTimes(1);
  finish({ value: 1, complete: false, more: true });
  await vi.advanceTimersByTimeAsync(150);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  h.stream.close();
});
it('retries read failures with backoff and never repeats financial actions', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  h.synchronize.mockRejectedValueOnce(new Error('HTTP 429'));
  await vi.advanceTimersByTimeAsync(150);
  expect(h.publish.mock.lastCall?.[0]).toMatchObject({ phase: 'degraded', reason: 'SYNC_FAILED' });
  await vi.advanceTimersByTimeAsync(2999);
  expect(h.synchronize).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  expect(h.publish.mock.lastCall?.[0].phase).toBe('live');
  expect(h.socket.sent.every((r) => ['subscribe', 'ping'].includes(r.method))).toBe(true);
  h.stream.close();
});
it('aborts in-flight recovery on disconnect and rejects its late publication', async () => {
  const h = setup();
  let finish!: (r: { value: number; complete: boolean; more: boolean }) => void;
  h.synchronize.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(150);
  const signal = h.synchronize.mock.calls[0]![0];
  h.socket.close();
  expect(signal.aborted).toBe(true);
  finish({ value: 999, complete: true, more: false });
  await vi.advanceTimersByTimeAsync(1000);
  expect(h.publish.mock.calls.some(([, value]) => value === 999)).toBe(false);
  h.stream.close();
  expect(vi.getTimerCount()).toBe(0);
  const n = h.publish.mock.calls.length;
  h.socket.message(order());
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.publish).toHaveBeenCalledTimes(n);
});

it('waits for local budget eligibility without repeated reads or network exponential backoff', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  h.synchronize.mockRejectedValueOnce(new RateLimitWaitError(55_000));
  await vi.advanceTimersByTimeAsync(150);
  expect(h.synchronize).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(54_999);
  expect(h.synchronize).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  expect(h.publish.mock.lastCall?.[0].phase).toBe('live');
  h.stream.close();
});

it.each(['receipt', 'push'])(
  'new %s reschedules an already-armed background quota wait',
  async (trigger) => {
    const h = setup();
    h.socket.ack('orderUpdates');
    h.socket.ack('userFills');
    h.synchronize.mockRejectedValueOnce(new RateLimitWaitError(55_000));
    await vi.advanceTimersByTimeAsync(150);
    expect(h.publish.mock.lastCall?.[0]).toMatchObject({
      phase: 'degraded',
      reason: 'RATE_LIMIT_WAIT',
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.synchronize).toHaveBeenCalledTimes(1);
    if (trigger === 'receipt') h.stream.refresh(true);
    else h.socket.message(order('filled', 102));
    await vi.advanceTimersByTimeAsync(150);
    expect(h.synchronize).toHaveBeenCalledTimes(2);
    expect(h.publish.mock.lastCall?.[0].phase).toBe('live');
    h.stream.close();
  },
);
it('an acknowledged cancellation wakes one targeted reconciliation without forcing all orders', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  await vi.advanceTimersByTimeAsync(150);
  h.stream.refreshOrder(7);
  h.stream.refreshOrder(7);
  await vi.advanceTimersByTimeAsync(150);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  expect(h.synchronize.mock.lastCall?.[1]).toEqual({ orderIds: [7], force: false });
  h.stream.close();
});
it('resumes write-deferred recovery promptly without changing normal poll cadence', async () => {
  const h = setup();
  h.socket.ack('orderUpdates');
  h.socket.ack('userFills');
  h.synchronize.mockResolvedValueOnce({
    value: 1,
    complete: false,
    more: true,
    retryAfterMs: 250,
  });
  await vi.advanceTimersByTimeAsync(150);
  await vi.advanceTimersByTimeAsync(249);
  expect(h.synchronize).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  h.socket.message(order());
  await vi.advanceTimersByTimeAsync(7999);
  expect(h.synchronize).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.synchronize).toHaveBeenCalledTimes(3);
  h.stream.close();
});
