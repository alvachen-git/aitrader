import { describe, expect, it, vi } from 'vitest';
import {
  ReadOnlyHttpTransport,
  ReadOnlyViolation,
  createReadOnlyWalletProvider,
  createReadOnlyWsSender,
} from '../../packages/hyperliquid-adapter/src';

const user = '0x0000000000000000000000000000000000000001';
describe('HTTP request boundary', () => {
  it.each([
    ['exchange', { type: 'order', orders: [] }],
    ['explorer', { type: 'blockDetails' }],
    ['https://example.com/info', { type: 'perpDexs' }],
    ['info', { type: 'approveBuilderFee', user }],
    ['info', { type: 'userFees', user }],
    ['info', { type: 'openOrders', user }],
    ['info', { type: 'openOrders', user, dex: 'other' }],
    ['info', { type: 'meta', dex: 'xyz', action: { type: 'order' } }],
    ['info', { type: 'l2Book', coin: 'NVDA' }],
    [
      'info',
      {
        type: 'candleSnapshot',
        req: { coin: 'xyz:NVDA', interval: '1m', startTime: 2, endTime: 1 },
      },
    ],
    [
      'info',
      {
        type: 'candleSnapshot',
        req: {
          coin: 'xyz:NVDA',
          interval: '1m',
          startTime: 0,
          endTime: 1,
          signature: 'unexpected',
        },
      },
    ],
  ])('rejects disallowed input before network (%s)', async (endpoint, payload) => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      new ReadOnlyHttpTransport({ fetch: fetcher }).request(endpoint, payload),
    ).rejects.toBeInstanceOf(ReadOnlyViolation);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('sends only fixed mainnet info requests, preserves raw decimals and disables redirects', async () => {
    const raw = '{"markPx":"123.000000000001"}';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(raw));
    const snapshot = await new ReadOnlyHttpTransport({ fetch: fetcher }).request('info', {
      type: 'meta',
      dex: 'xyz',
    });
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.hyperliquid.xyz/info',
      expect.objectContaining({
        method: 'POST',
        body: '{"type":"meta","dex":"xyz"}',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
      }),
    );
    expect(snapshot.data).toEqual({ markPx: '123.000000000001' });
    expect(snapshot.rawText).toBe(raw);
    expect(snapshot.receivedAtMs).toBeGreaterThanOrEqual(snapshot.startedAtMs);
  });

  it('does not retry 429 or expose response body as an error', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('private diagnostic', { status: 429 }));
    await expect(
      new ReadOnlyHttpTransport({ fetch: fetcher }).request('info', { type: 'perpDexs' }),
    ).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 429, message: 'HTTP_ERROR (429)' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects non-JSON success and oversized bodies', async () => {
    const bad = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>error</html>'));
    await expect(
      new ReadOnlyHttpTransport({ fetch: bad }).request('info', { type: 'perpDexs' }),
    ).rejects.toMatchObject({ code: 'INVALID_JSON' });
    const large = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('x'.repeat(5 * 1024 * 1024 + 1)));
    await expect(
      new ReadOnlyHttpTransport({ fetch: large }).request('info', { type: 'perpDexs' }),
    ).rejects.toMatchObject({ code: 'BODY_TOO_LARGE' });
  });

  it('does not send an already-aborted request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const controller = new AbortController();
    controller.abort();
    await expect(
      new ReadOnlyHttpTransport({ fetch: fetcher }).request(
        'info',
        { type: 'perpDexs' },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('enforces timeout without retry', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          });
        }),
    );
    await expect(
      new ReadOnlyHttpTransport({ fetch: fetcher, timeoutMs: 10 }).request('info', {
        type: 'perpDexs',
      }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('WebSocket outbound boundary', () => {
  it.each([
    { method: 'post', id: 1, request: { type: 'action', payload: { action: { type: 'order' } } } },
    { method: 'subscribe', subscription: { type: 'allMids' } },
    { method: 'subscribe', subscription: { type: 'openOrders', user } },
    { method: 'ping', action: { type: 'order' } },
  ])('rejects a disallowed WS message without sending', (payload) => {
    const socket = { send: vi.fn() };
    expect(() => createReadOnlyWsSender(socket).send(payload)).toThrow(ReadOnlyViolation);
    expect(socket.send).not.toHaveBeenCalled();
  });
  it('allows snapshot subscribe, matching unsubscribe and ping', () => {
    const socket = { send: vi.fn() };
    const sender = createReadOnlyWsSender(socket);
    sender.send({ method: 'subscribe', subscription: { type: 'l2Book', coin: 'xyz:NVDA' } });
    sender.send({ method: 'unsubscribe', subscription: { type: 'l2Book', coin: 'xyz:NVDA' } });
    sender.send({ method: 'ping' });
    expect(socket.send.mock.calls.map(([value]) => JSON.parse(value as string))).toEqual([
      { method: 'subscribe', subscription: { type: 'l2Book', coin: 'xyz:NVDA' } },
      { method: 'unsubscribe', subscription: { type: 'l2Book', coin: 'xyz:NVDA' } },
      { method: 'ping' },
    ]);
  });
});

describe('wallet read boundary', () => {
  it.each([
    'personal_sign',
    'eth_sign',
    'eth_signTypedData_v4',
    'eth_sendTransaction',
    'eth_sendRawTransaction',
    'wallet_sendCalls',
    'wallet_switchEthereumChain',
    'wallet_requestPermissions',
  ])('rejects %s before touching the provider', async (method) => {
    const provider = { request: vi.fn().mockResolvedValue([]) };
    await expect(createReadOnlyWalletProvider(provider).request({ method })).rejects.toBeInstanceOf(
      ReadOnlyViolation,
    );
    expect(provider.request).not.toHaveBeenCalled();
  });
  it('allows explicit connection/read calls but never connects during construction', async () => {
    const provider = { request: vi.fn().mockResolvedValue([user]) };
    const wrapped = createReadOnlyWalletProvider(provider);
    expect(provider.request).not.toHaveBeenCalled();
    for (const method of ['eth_requestAccounts', 'eth_accounts', 'eth_chainId'])
      await wrapped.request({ method });
    expect(provider.request).toHaveBeenCalledTimes(3);
  });
  it('rejects extra wallet params even on an allowed method', async () => {
    const provider = { request: vi.fn() };
    await expect(
      createReadOnlyWalletProvider(provider).request({
        method: 'eth_accounts',
        params: [{ action: 'send' }],
      }),
    ).rejects.toBeInstanceOf(ReadOnlyViolation);
    expect(provider.request).not.toHaveBeenCalled();
  });
});
