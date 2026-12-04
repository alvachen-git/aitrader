import { afterEach, expect, it, vi } from 'vitest';
import { TESTNET_ENVIRONMENT } from '../../packages/execution-domain/src';
import {
  TestnetPublicReader,
  TestnetPublicTransport,
  TestnetRegistry,
  TestnetAccountTransport,
} from '../../packages/execution-client/src';
import { browserRateBudget } from '../../packages/execution-client/src/rate-budget';
import { testnetCacheKey } from '../../packages/execution-domain/src';
import { testnetMetadata } from '../helpers/testnet';

function response(
  body: string | ReadableStream<Uint8Array>,
  status = 200,
  url: string = TESTNET_ENVIRONMENT.infoUrl,
) {
  const value = new Response(body, { status });
  Object.defineProperty(value, 'url', { value: url });
  return value;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it('canceled history consumer rejects immediately but dispatched response settles its real weight', async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('indexedDB', {});
  const reserve = vi
    .spyOn(browserRateBudget, 'read')
    .mockResolvedValue('00000000-0000-4000-8000-000000000001');
  const settle = vi.spyOn(browserRateBudget, 'settle').mockResolvedValue(undefined);
  let release!: (r: Response) => void;
  const network = vi.fn<(url: string, options: RequestInit) => Promise<Response>>(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  vi.stubGlobal('fetch', network);
  const abort = new AbortController();
  const request = new TestnetAccountTransport('0x' + '1'.repeat(40)).request(
    { type: 'userFills', user: '0x' + '1'.repeat(40), aggregateByTime: false },
    abort.signal,
  );
  await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(1));
  const rejected = expect(request).rejects.toMatchObject({ name: 'AbortError' });
  abort.abort();
  await rejected;
  expect(reserve).toHaveBeenCalledWith(120, 'normal', abort.signal, undefined);
  expect(network.mock.calls[0]![1].signal!.aborted).toBe(false);
  expect(settle).not.toHaveBeenCalled();
  release(response('[]'));
  await vi.waitFor(() =>
    expect(settle).toHaveBeenCalledExactlyOnceWith('00000000-0000-4000-8000-000000000001', 20),
  );
  expect(network).toHaveBeenCalledTimes(1);
});
it('abort immediately after admission refunds only the undispatched read', async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('indexedDB', {});
  const abort = new AbortController();
  vi.spyOn(browserRateBudget, 'read').mockImplementation(async () => {
    abort.abort();
    return '00000000-0000-4000-8000-000000000002';
  });
  const settle = vi.spyOn(browserRateBudget, 'settle').mockResolvedValue(undefined);
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  await expect(
    new TestnetPublicTransport().request({ type: 'l2Book', coin: 'BTC' }, abort.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(network).not.toHaveBeenCalled();
  expect(settle).toHaveBeenCalledExactlyOnceWith('00000000-0000-4000-8000-000000000002', 0);
});
it('binds book cache identity before awaiting the network and rejects stale references before sending', async () => {
  const registry = await TestnetRegistry.create(await testnetMetadata());
  const market = registry.resolve({ network: 'testnet', dex: 'xyz', coin: 'xyz:NVDA' });
  const mutable = structuredClone(market.reference);
  let release!: (value: Response) => void;
  const network = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  vi.stubGlobal('fetch', network);
  const reader = new TestnetPublicReader();
  const pending = reader.readBook(registry, mutable);
  mutable.assetId += 1;
  release(response('{"coin":"xyz:NVDA","time":1,"levels":[[],[]]}'));
  expect((await pending).key).toBe(testnetCacheKey(market.reference));
  await expect(reader.readBook(registry, mutable)).rejects.toThrow('STALE_MARKET_REFERENCE');
  expect(network).toHaveBeenCalledTimes(1);
});
it('only sends allowlisted public reads to fixed testnet /info, without credentials or redirects', async () => {
  const network = vi.fn().mockResolvedValue(response('[null]'));
  vi.stubGlobal('fetch', network);
  const result = await new TestnetPublicTransport().request({ type: 'perpDexs' });
  expect(network).toHaveBeenCalledExactlyOnceWith(
    TESTNET_ENVIRONMENT.infoUrl,
    expect.objectContaining({
      method: 'POST',
      body: '{"type":"perpDexs"}',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    }),
  );
  expect(result).toMatchObject({
    network: 'testnet',
    endpoint: TESTNET_ENVIRONMENT.infoUrl,
    data: [null],
  });
});
it.each([
  { type: 'order', orders: [] },
  { type: 'cancel', cancels: [] },
  { type: 'orderStatus', user: '0x0', oid: 1 },
  { type: 'perpDexs', url: 'https://api.hyperliquid.xyz/info' },
  { type: 'meta', dex: 'other' },
  { type: 'l2Book', coin: 'NVDA' },
  { type: 'l2Book', coin: 'abc:NVDA' },
])('rejects requests outside S2-01 capability before sending %#', async (payload) => {
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  await expect(new TestnetPublicTransport().request(payload)).rejects.toThrow();
  expect(network).not.toHaveBeenCalled();
});
it('rejects constructor overrides instead of silently ignoring URLs', () => {
  expect(
    () => new TestnetPublicTransport({ url: 'https://api.hyperliquid.xyz/info' } as never),
  ).toThrow();
});
it.each([429, 500])('does not retry HTTP %i', async (status) => {
  const network = vi.fn().mockResolvedValue(response('error', status));
  vi.stubGlobal('fetch', network);
  await expect(new TestnetPublicTransport().request({ type: 'perpDexs' })).rejects.toMatchObject({
    code: 'HTTP_ERROR',
    status,
  });
  expect(network).toHaveBeenCalledTimes(1);
});
it('rejects redirected/wrong-origin responses even if an injected network ignores redirect:error', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(response('[]', 200, 'https://api.hyperliquid.xyz/info')),
  );
  await expect(new TestnetPublicTransport().request({ type: 'perpDexs' })).rejects.toMatchObject({
    code: 'WRONG_ORIGIN',
  });
});
it('rejects invalid and oversized bodies', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response('not json')));
  await expect(new TestnetPublicTransport().request({ type: 'perpDexs' })).rejects.toMatchObject({
    code: 'INVALID_JSON',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(5 * 1024 * 1024 + 1));
            controller.close();
          },
        }),
      ),
    ),
  );
  await expect(new TestnetPublicTransport().request({ type: 'perpDexs' })).rejects.toMatchObject({
    code: 'BODY_TOO_LARGE',
  });
});
it('honors cancellation before sending and times out a stalled request without retrying', async () => {
  vi.useFakeTimers();
  const network = vi.fn(
    (_url, options: RequestInit) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal!.reason), {
          once: true,
        });
      }),
  );
  vi.stubGlobal('fetch', network);
  await expect(
    new TestnetPublicTransport().request({ type: 'perpDexs' }, AbortSignal.abort()),
  ).rejects.toThrow();
  expect(network).not.toHaveBeenCalled();
  const pending = new TestnetPublicTransport().request({ type: 'perpDexs' });
  const assertion = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(10_000);
  await assertion;
  expect(network).toHaveBeenCalledTimes(1);
});
