import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  TestnetPublicTransport,
  invalidateMetadataReads,
} from '../../packages/execution-client/src/http';
import { browserRateBudget } from '../../packages/execution-client/src/rate-budget';

const endpoint = 'https://api.hyperliquid-testnet.xyz/info';
const request = { type: 'meta', dex: '' };
const key = 'stockperp:testnet:instruments:v1:' + JSON.stringify(request);
let now = 1_000_000;
let values: Map<string, string>;
beforeEach(() => {
  now = 1_000_000;
  values = new Map();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.stubGlobal('window', {});
  vi.stubGlobal('indexedDB', {});
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  });
  vi.spyOn(browserRateBudget, 'read').mockResolvedValue('00000000-0000-0000-0000-000000000000');
  vi.spyOn(browserRateBudget, 'settle').mockResolvedValue(undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      const result = new Response(JSON.stringify({ universe: [] }));
      Object.defineProperty(result, 'url', { value: endpoint });
      return result;
    }),
  );
  invalidateMetadataReads();
});
afterEach(() => {
  invalidateMetadataReads();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('retains original age across reload cache reads and refreshes at the source 60-second boundary', async () => {
  values.set(
    key,
    JSON.stringify({
      network: 'testnet',
      endpoint,
      request,
      startedAtMs: now - 59_000,
      receivedAtMs: now - 59_000,
      data: { universe: [] },
    }),
  );
  const transport = new TestnetPublicTransport();
  const old = await transport.request(request);
  expect(old.startedAtMs).toBe(now - 59_000);
  expect(fetch).not.toHaveBeenCalled();
  now += 999;
  await transport.request(request);
  expect(fetch).not.toHaveBeenCalled();
  now += 1;
  await transport.request(request);
  expect(fetch).toHaveBeenCalledTimes(1);
  invalidateMetadataReads();
  expect(values.has(key)).toBe(false);
  await transport.request(request);
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('rejects future or wrong-scope persisted entries and never persists live market facts', async () => {
  const transport = new TestnetPublicTransport();
  values.set(
    key,
    JSON.stringify({
      network: 'testnet',
      endpoint,
      request: { type: 'meta', dex: 'xyz' },
      startedAtMs: now + 10,
      receivedAtMs: now + 10,
      data: {},
    }),
  );
  await transport.request(request);
  expect(fetch).toHaveBeenCalledTimes(1);
  const keys = [...values.keys()];
  await transport.request({ type: 'l2Book', coin: 'BTC' });
  await transport.request({ type: 'l2Book', coin: 'BTC' });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect([...values.keys()]).toEqual(keys);
});
