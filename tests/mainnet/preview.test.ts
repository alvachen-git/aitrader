import { expect, it, vi, afterEach } from 'vitest';
import {
  EXECUTION_PROFILE,
  executionScopeSchema,
  testnetReferenceSchema,
  assertWriteAccess,
  approvalActionSchema,
  reductionIssue,
} from '../../packages/execution-domain/src';
import {
  TestnetExchangeTransport,
  TestnetPublicTransport,
} from '../../packages/execution-client/src/http';
import { TestnetExchangeSocket } from '../../packages/execution-client/src/exchange-socket';
import { journalDatabaseName } from '../../packages/execution-client/src/journal';
import { buildL1TypedData, l1ReviewSchema } from '../../packages/execution-client/src/wallet/l1';
import { l1TypedDataSchema } from '../../packages/execution-client/src/wallet/typed-data';
import { createTestnetWalletProvider } from '../../packages/execution-client/src/wallet/policy';
import { diagnosticReport } from '../../packages/trading-ui/src/terminal/diagnostics';
const account = '0x' + '1'.repeat(40);
afterEach(() => vi.unstubAllGlobals());
it('is a fixed mainnet preview build, with no writable accounts or opening markets', () => {
  expect(EXECUTION_PROFILE.network).toBe('mainnet');
  expect(EXECUTION_PROFILE.mode).toBe('preview');
  expect(Object.isFrozen(EXECUTION_PROFILE)).toBe(true);
  expect(EXECUTION_PROFILE.accounts).toEqual([]);
  expect(() => assertWriteAccess(account)).toThrow('MAINNET_PREVIEW_ONLY');
});
it('blocks both HTTP and WS actions before any network dispatch', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(new TestnetExchangeTransport({ account }).send({})).rejects.toThrow(
    'MAINNET_PREVIEW_ONLY',
  );
  expect(() => new TestnetExchangeSocket(undefined, account).send({})).toThrow(
    'MAINNET_PREVIEW_ONLY',
  );
  expect(fetch).not.toHaveBeenCalled();
});
it('rejects testnet scopes, references, reviews, approvals and signed-data domains', () => {
  expect(
    executionScopeSchema.safeParse({ network: 'testnet', account, signer: account }).success,
  ).toBe(false);
  expect(
    testnetReferenceSchema.safeParse({
      key: { network: 'testnet', dex: '', coin: 'BTC' },
      assetId: 0,
      revision: 'a'.repeat(64),
    }).success,
  ).toBe(false);
  expect(l1ReviewSchema.safeParse({ network: 'testnet' }).success).toBe(false);
  const typed = buildL1TypedData(
    { type: 'cancel', cancels: [{ a: 0, o: 123 }] },
    Date.now(),
    Date.now() + 30000,
  );
  expect(typed.message.source).toBe('a');
  expect(
    l1TypedDataSchema.safeParse({ ...typed, message: { ...typed.message, source: 'b' } }).success,
  ).toBe(false);
  expect(
    approvalActionSchema.safeParse({
      type: 'approveAgent',
      signatureChainId: '0x1',
      hyperliquidChain: 'Testnet',
      agentAddress: account,
      agentName: `StockPerpTest valid_until ${Date.now() + 30000}`,
      nonce: Date.now(),
    }).success,
  ).toBe(false);
});
it('blocks mainnet wallet authorization in preview builds', async () => {
  const request = vi.fn();
  const { buildApprovalTypedData } =
    await import('../../packages/execution-client/src/wallet/typed-data');
  const nonce = Date.now();
  const typed = buildApprovalTypedData({
    type: 'approveAgent',
    signatureChainId: '0x1',
    hyperliquidChain: 'Mainnet',
    agentAddress: account,
    agentName: `StockPerpMain valid_until ${nonce + 30000}`,
    nonce,
  });
  await expect(
    createTestnetWalletProvider({ request }).request({
      method: 'eth_signTypedData_v4',
      params: [account, JSON.stringify(typed)],
    }),
  ).rejects.toThrow('MAINNET_PREVIEW_ONLY');
  expect(request).not.toHaveBeenCalled();
});
it('uses separate durable namespaces and does not impose opening caps on mainnet reduction', () => {
  expect(journalDatabaseName('execution')).toBe('stockperp-mainnet-execution-v1');
  expect(journalDatabaseName('simulation')).toBe('stockperp-mainnet-simulation-v1');
  expect(reductionIssue('1', '0.5', 5, '60000')).toBe(null);
  expect(reductionIssue('1', '2', 5, '60000')).toBe('exceeds');
  expect(reductionIssue('1', '0.00001', 5, '60000')).toBe('minimum');
});
it('reads only the fixed mainnet endpoint and rejects redirected or foreign responses', async () => {
  const fetch = vi.fn(async (input: unknown) => {
    expect(input).toBe('https://api.hyperliquid.xyz/info');
    return {
      ok: true,
      redirected: false,
      url: 'https://api.hyperliquid-testnet.xyz/info',
      body: { cancel: vi.fn() },
    };
  });
  vi.stubGlobal('fetch', fetch);
  await expect(new TestnetPublicTransport().request({ type: 'meta', dex: '' })).rejects.toThrow(
    'WRONG_ORIGIN',
  );
  expect(fetch.mock.calls[0]?.[0]).toBe('https://api.hyperliquid.xyz/info');
  expect(() => new TestnetPublicTransport({ url: 'https://example.com' } as never)).toThrow();
});
it('exports only allowlisted timings, without account/order/request contents', () => {
  const report = diagnosticReport([
    { name: 'stockperp.submit.feedback', duration: 42 },
    { name: account, duration: 1 },
    { name: 'stockperp.submit.exchange', duration: NaN },
  ]);
  expect(report.network).toBe('mainnet');
  expect(JSON.stringify(report)).not.toContain(account);
  expect(report.timings['submit.feedback']).toEqual({ count: 1, p50Ms: 42, p95Ms: 42, p99Ms: 42 });
});
