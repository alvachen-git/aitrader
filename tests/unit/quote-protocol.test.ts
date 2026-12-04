import { describe, expect, it, vi } from 'vitest';
import { decodeQuoteMessage } from '../../packages/hyperliquid-adapter/src/quotes/protocol';
import { createQuoteSocketFactory } from '../../packages/hyperliquid-adapter/src/quotes/socket';
import { book, candle, trade, ctx } from '../helpers/quotes';

describe('verified quote frame shapes', () => {
  it('accepts a single live candle and the documented array shape', () => {
    for (const data of [candle(), [candle()]])
      expect(decodeQuoteMessage(JSON.stringify({ channel: 'candle', data }))).toMatchObject({
        channel: 'candle',
        interval: '1m',
        coin: 'xyz:NVDA',
        data: [candle()],
      });
  });
  it('normalizes only the observed default l2Book acknowledgement fields', () => {
    const message = {
      channel: 'subscriptionResponse',
      data: {
        method: 'subscribe',
        subscription: {
          type: 'l2Book',
          coin: 'xyz:NVDA',
          nSigFigs: null,
          mantissa: null,
          fast: false,
        },
      },
    };
    expect(decodeQuoteMessage(JSON.stringify(message))).toMatchObject({
      subscription: { type: 'l2Book', coin: 'xyz:NVDA' },
    });
    for (const changed of [{ fast: true }, { nSigFigs: 3 }, { mantissa: 5 }])
      expect(() =>
        decodeQuoteMessage(
          JSON.stringify({
            ...message,
            data: { ...message.data, subscription: { ...message.data.subscription, ...changed } },
          }),
        ),
      ).toThrow();
  });
  it('decodes the four public quote channels and preserves missing price fields', () => {
    expect(decodeQuoteMessage(JSON.stringify({ channel: 'l2Book', data: book() })).channel).toBe(
      'l2Book',
    );
    expect(decodeQuoteMessage(JSON.stringify({ channel: 'trades', data: [trade()] })).channel).toBe(
      'trades',
    );
    expect(
      decodeQuoteMessage(
        JSON.stringify({
          channel: 'activeAssetCtx',
          data: { coin: 'xyz:NVDA', ctx: { ...ctx, oraclePx: null } },
        }),
      ),
    ).toMatchObject({ data: { values: { oraclePx: null } } });
    expect(decodeQuoteMessage(JSON.stringify({ channel: 'pong' }))).toEqual({ channel: 'pong' });
    expect(decodeQuoteMessage(JSON.stringify({ channel: 'trades', data: [] }))).toEqual({
      channel: 'empty',
    });
  });
  it.each([
    'not-json',
    'x'.repeat(1024 * 1024 + 1),
    JSON.stringify({ channel: 'orderUpdates', data: [] }),
    JSON.stringify({ channel: 'trades', data: [trade(), trade('xyz:TSLA')] }),
    JSON.stringify({ channel: 'candle', data: [candle(), candle('xyz:NVDA', '1h')] }),
    JSON.stringify({ channel: 'activeAssetCtx', data: { coin: 'other:NVDA', ctx } }),
  ])('rejects malformed, unsupported or mismatched incoming data', (raw) =>
    expect(() => decodeQuoteMessage(raw)).toThrow(),
  );
});

describe('native quote socket capability boundary', () => {
  class Native extends EventTarget {
    readyState: 0 | 1 | 2 | 3 = 1;
    send = vi.fn<(raw: string) => void>();
    close = vi.fn(() => {
      this.readyState = 3;
    });
  }
  it('connects only to fixed mainnet, rejects account/exchange requests, and detaches listeners', () => {
    const native = new Native();
    const make = vi.fn(() => native);
    const handlers = { open: vi.fn(), message: vi.fn(), close: vi.fn(), error: vi.fn() };
    const connection = createQuoteSocketFactory({ createSocket: make })(handlers);
    expect(make).toHaveBeenCalledWith('wss://api.hyperliquid.xyz/ws');
    native.dispatchEvent(new Event('open'));
    expect(handlers.open).toHaveBeenCalledTimes(1);
    connection.send({ method: 'subscribe', subscription: { type: 'l2Book', coin: 'xyz:NVDA' } });
    connection.send({ method: 'ping' });
    for (const input of [
      { method: 'post', request: { type: 'action' } },
      {
        method: 'subscribe',
        subscription: { type: 'openOrders', user: '0x' + '1'.repeat(40), dex: 'xyz' },
      },
      { method: 'subscribe', subscription: { type: 'l2Book', coin: 'xyz:NVDA', fast: true } },
    ])
      expect(() => connection.send(input)).toThrow();
    expect(native.send).toHaveBeenCalledTimes(2);
    native.dispatchEvent(new MessageEvent('message', { data: '{"channel":"pong"}' }));
    expect(handlers.message).toHaveBeenCalledTimes(1);
    connection.close();
    connection.close();
    native.dispatchEvent(new MessageEvent('message', { data: 'late' }));
    native.dispatchEvent(new Event('close'));
    expect(handlers.message).toHaveBeenCalledTimes(1);
    expect(handlers.close).not.toHaveBeenCalled();
    expect(native.close).toHaveBeenCalledTimes(1);
    expect(() => connection.send({ method: 'ping' })).toThrow('WS_NOT_OPEN');
  });
  it('refuses binary/oversized frames before forwarding them', () => {
    const native = new Native();
    const handlers = { open: vi.fn(), message: vi.fn(), close: vi.fn(), error: vi.fn() };
    const connection = createQuoteSocketFactory({ createSocket: () => native })(handlers);
    native.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([1]) }));
    native.dispatchEvent(new MessageEvent('message', { data: 'x'.repeat(1024 * 1024 + 1) }));
    expect(handlers.message).not.toHaveBeenCalled();
    expect(handlers.error).toHaveBeenCalledTimes(2);
    connection.close();
  });
});
