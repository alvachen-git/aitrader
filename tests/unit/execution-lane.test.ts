import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TestnetExchangeSocket } from '../../packages/execution-client/src/exchange-socket';
import * as socketBudget from '../../packages/execution-client/src/socket-budget';
import { TestnetExchangeTransport } from '../../packages/execution-client/src/http';

class Socket extends EventTarget {
  readyState = 0;
  sent: { method: string; id: number; request?: { type: string; payload: unknown } }[] = [];
  send(value: string) {
    this.sent.push(JSON.parse(value));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  reply(id: number, type: string, payload: unknown) {
    this.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({ channel: 'post', data: { id, response: { type, payload } } }),
      }),
    );
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}
const body = () => ({
  action: { type: 'cancel', cancels: [{ a: 0, o: 7 }] },
  nonce: Date.now(),
  expiresAfter: Date.now() + 60_000,
  signature: { r: '0x' + '1'.repeat(64), s: '0x' + '2'.repeat(64), v: 27 },
});
const sockets: Socket[] = [],
  clients: TestnetExchangeSocket[] = [];
function setup() {
  const client = new TestnetExchangeSocket((url) => {
    expect(url).toBe('wss://api.hyperliquid-testnet.xyz/ws');
    const socket = new Socket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  clients.push(client);
  client.warmup();
  const socket = sockets.at(-1)!;
  socket.open();
  return { client, socket };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  clients.splice(0).forEach((c) => c.close());
  sockets.splice(0);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it('requires a read-only capability response; matches out-of-order replies by unique ID', async () => {
  const { client, socket } = setup();
  expect(client.available).toBe(false);
  expect(socket.sent).toEqual([
    { method: 'post', id: 0, request: { type: 'info', payload: { type: 'meta', dex: '' } } },
  ]);
  socket.reply(0, 'info', { universe: [] });
  expect(client.available).toBe(true);
  const a = client.send(body()),
    b = client.send({ ...body(), nonce: Date.now() + 1 });
  socket.reply(2, 'action', { second: true });
  socket.reply(999, 'action', {});
  socket.reply(1, 'action', { first: true });
  await expect(a).resolves.toEqual({ first: true });
  await expect(b).resolves.toEqual({ second: true });
  socket.reply(1, 'action', { duplicate: true });
  expect(client.available).toBe(true);
});
for (const failure of ['disconnect', 'timeout', 'abort', 'send-error', 'server-error'])
  it(`${failure} after dispatch is unknown and never automatically resent`, async () => {
    const { client, socket } = setup();
    socket.reply(0, 'info', { universe: [] });
    const abort = new AbortController();
    if (failure === 'send-error')
      vi.spyOn(socket, 'send').mockImplementation(() => {
        throw new Error('connection lost');
      });
    const result = client.send(body(), abort.signal);
    const checked = expect(result).rejects.toThrow(
      failure === 'server-error' ? 'EXCHANGE_RATE_LIMITED' : 'EXCHANGE_RESULT_UNKNOWN',
    );
    if (failure === 'disconnect') socket.close();
    if (failure === 'timeout') await vi.advanceTimersByTimeAsync(10_000);
    if (failure === 'abort') abort.abort();
    if (failure === 'server-error') socket.reply(1, 'error', 'rate limited');
    await checked;
    expect(socket.sent.filter((r) => r.request?.type === 'action').length).toBeLessThanOrEqual(1);
  });
it('expired, unscoped/extra payloads and approval actions cannot use execution socket', () => {
  const { client, socket } = setup();
  socket.reply(0, 'info', { universe: [] });
  expect(() => client.send({ ...body(), expiresAfter: Date.now() - 1 })).toThrow();
  expect(() => client.send({ ...body(), vaultAddress: '0x' + '1'.repeat(40) })).toThrow();
  expect(() => client.send({ ...body(), action: { type: 'approveAgent' } })).toThrow();
  expect(socket.sent).toHaveLength(1);
});
it('handshake timeout uses no writes, reconnect is bounded and close is final', async () => {
  const { client, socket } = setup();
  await vi.advanceTimersByTimeAsync(3000);
  expect(client.available).toBe(false);
  expect(socket.readyState).toBe(3);
  client.warmup();
  expect(sockets).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5000);
  client.warmup();
  expect(sockets).toHaveLength(2);
  client.close();
  client.warmup();
  expect(sockets).toHaveLength(2);
});
it('the exchange transport never falls back to HTTP after a warm socket loses the reply', async () => {
  const socket = new Socket();
  vi.stubGlobal('window', {});
  vi.spyOn(socketBudget, 'createBudgetedSocket').mockReturnValue(socket as unknown as WebSocket);
  const http = vi.fn();
  vi.stubGlobal('fetch', http);
  const transport = new TestnetExchangeTransport();
  transport.warmup();
  socket.open();
  socket.reply(0, 'info', { universe: [] });
  const result = transport.send(body());
  const checked = expect(result).rejects.toThrow('EXCHANGE_RESULT_UNKNOWN');
  socket.close();
  await checked;
  expect(http).not.toHaveBeenCalled();
  transport.close();
});
