import { afterEach, expect, it, vi } from 'vitest';
import { recoverTypedDataAddress } from 'viem';
import {
  approvalActionSchema,
  approvalEnvelopeSchema,
  executionEnvelopeSchema,
  SESSION_DURATION_MS,
} from '../../packages/execution-domain/src';
import {
  buildApprovalTypedData,
  walletTypedDataSchema,
} from '../../packages/execution-client/src/wallet/typed-data';
import { SessionAgent } from '../../packages/execution-client/src/wallet/session-agent';
import { ExecutionSigner } from '../../packages/execution-client/src/wallet/signer';
import { buildL1TypedData } from '../../packages/execution-client/src/wallet/l1';
import {
  TESTNET_EXCHANGE_URL,
  TestnetExchangeTransport,
} from '../../packages/execution-client/src/http';
import { signSynthetic, syntheticAddress } from '../helpers/signing';
import type { SigningBinding } from '../../packages/execution-client/src/wallet/types';
import { inspectSourceBoundary } from '../../scripts/lib/source-boundaries';

function binding() {
  let current = true;
  const callbacks = new Set<() => void>();
  const request = vi.fn(async (r: { method: string; params?: readonly unknown[] }) => {
    if (r.method === 'eth_accounts') return [syntheticAddress];
    if (r.method === 'eth_chainId') return '0x38';
    const data = JSON.parse(r.params![1] as string);
    expect(data.domain.chainId).toBe(56);
    return signSynthetic(JSON.stringify(data));
  });
  const value: SigningBinding = {
    provider: { request },
    account: syntheticAddress,
    walletId: 'synthetic',
    chainId: '0x38',
    isCurrent: () => current,
    onInvalidate: (cb) => {
      callbacks.add(cb);
      return () => {
        callbacks.delete(cb);
      };
    },
  };
  return {
    value,
    request,
    invalidate: () => {
      current = false;
      for (const cb of [...callbacks]) cb();
    },
  };
}
const action = {
  type: 'order',
  orders: [
    {
      a: 0,
      b: true,
      p: '60000',
      s: '0.0002',
      r: false,
      t: { limit: { tif: 'Gtc' } },
      c: '0x' + '1'.repeat(32),
    },
  ],
  grouping: 'na',
};
function response(body: unknown, status = 200, url = TESTNET_EXCHANGE_URL) {
  const r = new Response(JSON.stringify(body), { status });
  Object.defineProperty(r, 'url', { value: url });
  return r;
}
afterEach(() => vi.unstubAllGlobals());
it('uses actual wallet chain for Testnet approval, recovers master, and L1 session stays 1337/b', async () => {
  const b = binding(),
    agent = new SessionAgent(b.value),
    nonce = Date.now();
  const input = agent.approval(nonce),
    data = buildApprovalTypedData(input);
  expect(data.domain.chainId).toBe(56);
  expect(data.message.hyperliquidChain).toBe('Testnet');
  const signer = new ExecutionSigner(b.value),
    handle = await signer.approveSession(input);
  const approval = handle.consume();
  expect(approvalEnvelopeSchema.safeParse(approval).success).toBe(true);
  expect(() => handle.consume()).toThrow('SIGNATURE_ALREADY_CONSUMED');
  await expect(agent.sign(action, nonce, nonce + 60000)).rejects.toThrow('SESSION_UNAVAILABLE');
  agent.confirmApproval();
  const signed = await agent.sign(action, nonce, nonce + 60000);
  const raw = (signed.signature.r +
    signed.signature.s.slice(2) +
    signed.signature.v.toString(16)) as `0x${string}`;
  const typed = buildL1TypedData(signed.action, nonce, nonce + 60000);
  expect(typed.domain.chainId).toBe(1337);
  expect(typed.message.source).toBe('b');
  expect(
    (
      await recoverTypedDataAddress({
        ...typed,
        domain: { ...typed.domain, chainId: 1337n },
        message: { ...typed.message, connectionId: typed.message.connectionId as `0x${string}` },
        signature: raw,
      })
    ).toLowerCase(),
  ).toBe(agent.address);
  expect(b.request.mock.calls.filter(([q]) => q.method === 'eth_signTypedData_v4')).toHaveLength(1);
  expect(JSON.stringify(agent)).not.toContain('privateKey');
  agent.destroy();
  signer.dispose();
});
it.each(['Mainnet', 'mainnet'])('rejects approval environment %s', (network) => {
  const a = new SessionAgent(binding().value),
    input = a.approval(Date.now());
  expect(approvalActionSchema.safeParse({ ...input, hyperliquidChain: network }).success).toBe(
    false,
  );
  const data = buildApprovalTypedData(input);
  expect(
    walletTypedDataSchema.safeParse({
      ...data,
      message: { ...data.message, hyperliquidChain: network },
    }).success,
  ).toBe(false);
  a.destroy();
});
it('refuses mismatched approval nonce, excessive expiry, builder, transfer and arbitrary agent names', () => {
  const a = new SessionAgent(binding().value),
    nonce = Date.now(),
    input = a.approval(nonce);
  for (const changed of [
    { ...input, agentName: 'OtherApp' },
    { ...input, agentName: `StockPerpTest valid_until ${nonce + SESSION_DURATION_MS + 1}` },
    { ...input, type: 'withdraw3' },
    { ...input, builder: {} },
  ])
    expect(approvalActionSchema.safeParse(changed).success).toBe(false);
  const signature = { r: '0x' + '1'.repeat(64), s: '0x' + '2'.repeat(64), v: 27 };
  expect(
    approvalEnvelopeSchema.safeParse({ action: input, nonce: nonce + 1, signature }).success,
  ).toBe(false);
  a.destroy();
});
it('invalidating, disconnecting or expiring a session drops its capability', async () => {
  const b = binding(),
    a = new SessionAgent(b.value);
  a.confirmApproval();
  b.invalidate();
  expect(a.ready).toBe(false);
  await expect(a.sign(action, Date.now(), Date.now() + 1000)).rejects.toThrow();
  let now = Date.now();
  const c = new SessionAgent(binding().value, () => now);
  c.confirmApproval();
  now += SESSION_DURATION_MS;
  expect(c.ready).toBe(false);
  await expect(c.sign(action, now, now + 1000)).rejects.toThrow();
  c.destroy();
});
it('fixed Exchange rejects URL override, mainnet approval, missing expiry and extra actions before sending', async () => {
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  expect(
    () => new TestnetExchangeTransport({ url: 'https://api.hyperliquid.xyz/exchange' } as never),
  ).toThrow();
  const signature = { r: '0x' + '1'.repeat(64), s: '0x' + '2'.repeat(64), v: 27 };
  for (const envelope of [
    { action, nonce: Date.now(), signature },
    { action: { type: 'usdSend' }, nonce: Date.now(), signature },
    { action, nonce: Date.now(), signature, expiresAfter: Date.now() - 1 },
  ])
    await expect(new TestnetExchangeTransport().send(envelope)).rejects.toThrow();
  expect(network).not.toHaveBeenCalled();
});
it.each(['throw', '429', 'wrong-origin', 'invalid-json'])(
  'Exchange %s is never retried',
  async (mode) => {
    const network = vi.fn(async () => {
      if (mode === 'throw') throw new Error('connection lost');
      if (mode === '429') return response({}, 429);
      if (mode === 'wrong-origin') return response({}, 200, 'https://api.hyperliquid.xyz/exchange');
      const r = response({});
      Object.defineProperty(r, 'body', { value: new Response('bad JSON').body });
      return r;
    });
    vi.stubGlobal('fetch', network);
    const nonce = Date.now();
    await expect(
      new TestnetExchangeTransport().send({
        action,
        nonce,
        expiresAfter: nonce + 60000,
        signature: { r: '0x' + '1'.repeat(64), s: '0x' + '2'.repeat(64), v: 27 },
      }),
    ).rejects.toThrow();
    expect(network).toHaveBeenCalledTimes(1);
  },
);
it('only the isolated session module can create ephemeral keys; S1 stays blocked', () => {
  const source =
    "import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'; const a=privateKeyToAccount(generatePrivateKey()); a.signTypedData(x);";
  expect(
    inspectSourceBoundary('packages/execution-client/src/wallet/session-agent.ts', source),
  ).toEqual([]);
  expect(inspectSourceBoundary('apps/web/app/x.ts', source).length).toBeGreaterThan(0);
  expect(inspectSourceBoundary('apps/testnet-web/app/x.ts', source).length).toBeGreaterThan(0);
  expect(executionEnvelopeSchema.safeParse({ action: { type: 'approveAgent' } }).success).toBe(
    false,
  );
});

it('matches the independent official Python SDK approval vector on BNB chain 56', async () => {
  const fixture = (await import('../fixtures/synthetic/execution/session-approval-vector.json'))
    .default;
  const data = buildApprovalTypedData(approvalActionSchema.parse(fixture.action));
  const signature = await signSynthetic(JSON.stringify(data));
  expect(signature).toBe(fixture.signature);
  expect(
    (
      await recoverTypedDataAddress({
        ...data,
        domain: { ...data.domain, chainId: 56n },
        message: {
          ...data.message,
          nonce: BigInt(data.message.nonce),
          agentAddress: data.message.agentAddress as `0x${string}`,
        },
        signature: signature as `0x${string}`,
      })
    ).toLowerCase(),
  ).toBe(fixture.address);
});
