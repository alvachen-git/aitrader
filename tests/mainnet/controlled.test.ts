import { expect, it, vi } from 'vitest';
vi.mock('../../packages/execution-profile/src/mainnet-release', () => ({
  MAINNET_RELEASE: {
    mode: 'controlled',
    synthetic: true,
    trial: null,
    accounts: ['0x' + '1'.repeat(40)],
    openingMarkets: ['BTC', 'xyz:NVDA'],
  },
}));
import { recoverTypedDataAddress } from 'viem';
import {
  EXECUTION_PROFILE,
  assertWriteAccess,
  assertOpeningAccess,
  assertBatchOpeningLimits,
  executionEnvelopeSchema,
  orderActionSchema,
} from '../../packages/execution-domain/src';
import { SessionAgent } from '../../packages/execution-client/src/wallet/session-agent';
import { buildL1TypedData } from '../../packages/execution-client/src/wallet/l1';
import { TestnetRegistry } from '../../packages/execution-client/src/registry';
import { testnetMetadata } from '../helpers/testnet';
const account = '0x' + '1'.repeat(40);
it('permits only the approved account, while cancellation/reduction need no opening-market permission', () => {
  expect(EXECUTION_PROFILE.mode).toBe('controlled');
  expect(() => assertWriteAccess(account)).not.toThrow();
  expect(() => assertWriteAccess('0x' + '2'.repeat(40))).toThrow('MAINNET_ACCOUNT_NOT_APPROVED');
  expect(() => assertOpeningAccess('BTC', false)).not.toThrow();
  expect(() => assertOpeningAccess('xyz:AMD', false)).toThrow('MARKET_NOT_APPROVED');
  expect(() => assertOpeningAccess('xyz:AMD', true)).not.toThrow();
});
it('enforces a five-order / 100 USD aggregate cap, without netting opposite-side orders', () => {
  expect(() =>
    assertBatchOpeningLimits([
      { price: '58000', quantity: '0.0002' },
      { price: '58000', quantity: '0.0002' },
    ]),
  ).not.toThrow();
  expect(() =>
    assertBatchOpeningLimits(
      Array.from({ length: 6 }, () => ({ price: '58000', quantity: '0.0002' })),
    ),
  ).toThrow('BATCH_SIZE');
  expect(() =>
    assertBatchOpeningLimits([
      { price: '60000', quantity: '0.001' },
      { price: '60000', quantity: '0.001' },
    ]),
  ).toThrow('BATCH_NOTIONAL_LIMIT');
});
it('signs mainnet source a with a fresh in-memory agent; expiry/teardown never keeps a usable key', async () => {
  let current = true;
  const binding = {
    account,
    chainId: '0x38',
    walletId: 'synthetic',
    provider: { request: vi.fn() },
    isCurrent: () => current,
    onInvalidate: () => () => {},
  };
  const first = new SessionAgent(binding),
    second = new SessionAgent(binding);
  try {
    expect(first.address).not.toBe(second.address);
    expect(first.approval(Date.now()).hyperliquidChain).toBe('Mainnet');
    expect(first.approval(Date.now()).agentName).toMatch(/^StockPerpMain valid_until /);
    first.confirmApproval();
    const nonce = Date.now(),
      expiry = nonce + 30000,
      action = { type: 'cancel', cancels: [{ a: 1, o: 123 }] };
    const signed = await first.sign(action, nonce, expiry);
    const signature =
      `${signed.signature.r}${signed.signature.s.slice(2)}${signed.signature.v.toString(16)}` as `0x${string}`;
    const typed = buildL1TypedData(action, nonce, expiry);
    const recovered = await recoverTypedDataAddress({
      ...typed,
      signature,
    } as unknown as Parameters<typeof recoverTypedDataAddress>[0]);
    expect(recovered.toLowerCase()).toBe(first.address);
    const wrong = await recoverTypedDataAddress({
      ...typed,
      message: { ...typed.message, source: 'b' },
      signature,
    } as unknown as Parameters<typeof recoverTypedDataAddress>[0]);
    expect(wrong.toLowerCase()).not.toBe(first.address);
    expect(
      executionEnvelopeSchema.safeParse({
        ...signed,
        action: { ...action, builder: { b: account, f: 10 } },
      }).success,
    ).toBe(false);
    current = false;
    await expect(first.sign(action, nonce, expiry)).rejects.toThrow('SESSION_UNAVAILABLE');
  } finally {
    first.destroy();
    second.destroy();
  }
  expect(first.ready).toBe(false);
});
it('derives IDs from this network metadata and rejects mixed-network generations', async () => {
  const old = await testnetMetadata();
  const input = old.map((s) => ({
    ...s,
    network: 'mainnet' as const,
    endpoint: 'https://api.hyperliquid.xyz/info',
    startedAtMs: Date.now(),
    receivedAtMs: Date.now(),
    data: structuredClone(s.data),
  }));
  for (const s of input) {
    if (s.request.type === 'meta') {
      const data = s.data as { universe: { name: string }[] };
      data.universe.unshift({
        ...data.universe[0]!,
        name: (s.request.dex ? s.request.dex + ':' : '') + 'SYNTHETIC_EXTRA_ASSET',
      });
    }
  }
  const registry = await TestnetRegistry.create(input);
  expect(registry.resolve({ network: 'mainnet', dex: '', coin: 'BTC' }).reference.assetId).toBe(4);
  expect(() => registry.resolve({ network: 'testnet', dex: '', coin: 'BTC' })).toThrow();
  await expect(TestnetRegistry.create([old[0]!, ...input.slice(1)])).rejects.toThrow();
});

it('rechecks opening caps at the signed-wire boundary but allows larger reduce-only orders', () => {
  const row = {
    a: 4,
    b: true,
    p: '60000',
    s: '0.002',
    r: false,
    t: { limit: { tif: 'Gtc' } },
    c: '0x' + '1'.repeat(32),
  };
  expect(
    orderActionSchema.safeParse({ type: 'order', orders: [row], grouping: 'na' }).success,
  ).toBe(false);
  expect(
    orderActionSchema.safeParse({ type: 'order', orders: [{ ...row, r: true }], grouping: 'na' })
      .success,
  ).toBe(true);
  expect(
    orderActionSchema.safeParse({
      type: 'order',
      orders: Array.from({ length: 6 }, (_, i) => ({
        ...row,
        s: '0.0002',
        c: '0x' + String(i + 1).repeat(32),
      })),
      grouping: 'na',
    }).success,
  ).toBe(false);
});
