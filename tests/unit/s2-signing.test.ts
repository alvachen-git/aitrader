import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashTypedData, type TypedDataDefinition } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import vectors from '../fixtures/synthetic/execution/signing-vectors.json';
import {
  buildL1TypedData,
  canonicalAction,
  l1ReviewSchema,
  reviewPreparedIntent,
  type L1Review,
} from '../../packages/execution-client/src/wallet/l1';
import {
  normalizeSignature,
  ExecutionSigner,
} from '../../packages/execution-client/src/wallet/signer';
import { createTestnetWalletProvider } from '../../packages/execution-client/src/wallet/policy';
import { createReadOnlyWalletProvider as s1Read } from '../../packages/hyperliquid-adapter/src/policy';
import {
  markDispatchStarted,
  newJournal,
  prepareIntent,
} from '../../packages/execution-domain/src';
import { seed } from '../helpers/execution';
// Public scalar 1, exclusively synthetic/offline. All vector actions expired in 2023.
const key = privateKeyToAccount(('0x' + '0'.repeat(63) + '1') as `0x${string}`);
const now = 1700000000000;
function review(): L1Review {
  return l1ReviewSchema.parse({
    network: 'testnet',
    walletId: 'synthetic',
    account: key.address,
    reference: {
      key: { network: 'testnet', dex: '', coin: 'BTC' },
      assetId: 0,
      revision: 'a'.repeat(64),
    },
    contextRevision: 'preview-1',
    clientIntentId: 'intent_' + '1'.repeat(32),
    nonce: now,
    expiresAfter: now + 60000,
    action: vectors.vectors[0]!.action,
  });
}
function fixture(initialChain = '0x539') {
  let active = true;
  let account = key.address.toLowerCase(),
    chain = initialChain;
  const listeners = new Set<() => void>();
  let clock = now;
  let handler = (raw: string): Promise<unknown> =>
    key.signTypedData(JSON.parse(raw) as TypedDataDefinition);
  const requests: { method: string; params?: readonly unknown[] }[] = [];
  const provider = {
    request: vi.fn(async (input: { method: string; params?: readonly unknown[] }) => {
      requests.push(input);
      if (input.method === 'eth_accounts') return [account];
      if (input.method === 'eth_chainId') return chain;
      if (input.method === 'eth_signTypedData_v4') return handler(input.params![1] as string);
      throw new Error('unexpected RPC');
    }),
  };
  const binding = {
    provider,
    walletId: 'synthetic',
    account,
    chainId: chain,
    isCurrent: () => active,
    onInvalidate(callback: () => void) {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
  };
  const signer = new ExecutionSigner(binding, () => clock);
  return {
    signer,
    binding,
    provider,
    requests,
    handler(fn: typeof handler) {
      handler = fn;
    },
    clock(time: number) {
      clock = time;
    },
    changeAccount(value: string) {
      account = value;
    },
    changeChain(value: string) {
      chain = value;
    },
    invalidate() {
      active = false;
      for (const listener of listeners) listener();
    },
  };
}
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());
describe('official Python SDK fixed vectors and testnet-only typed data', () => {
  it.each(vectors.vectors)(
    '$name matches independent action hash, digest, signature and address',
    async (v) => {
      const data = buildL1TypedData(v.action, v.nonce, v.expiresAfter);
      expect(data.message).toEqual({ source: 'b', connectionId: v.connectionId });
      expect(hashTypedData(data as TypedDataDefinition)).toBe(v.digest);
      expect(
        hashTypedData({
          ...data,
          message: { ...data.message, source: 'a' },
        } as TypedDataDefinition),
      ).toBe(v.mainnetDigest);
      expect(v.digest).not.toBe(v.mainnetDigest);
      expect(v.connectionId).not.toBe(v.noExpiryConnectionId);
      expect(await key.signTypedData(data as TypedDataDefinition)).toBe(v.signature);
      expect(key.address.toLowerCase()).toBe(v.recoveredAddress);
    },
  );
  it('canonicalizes caller property order; changing nonce, expiry or reduce-only changes hash', () => {
    const v = vectors.vectors[0]!;
    const original = buildL1TypedData(v.action, v.nonce, v.expiresAfter);
    const action = canonicalAction(v.action);
    const reordered = Object.fromEntries(Object.entries(action).reverse());
    expect(buildL1TypedData(reordered, v.nonce, v.expiresAfter)).toEqual(original);
    expect(buildL1TypedData(action, v.nonce + 1, v.expiresAfter)).not.toEqual(original);
    expect(buildL1TypedData(action, v.nonce, v.expiresAfter + 1)).not.toEqual(original);
    if (action.type === 'order') {
      action.orders[0]!.r = true;
      expect(buildL1TypedData(action, v.nonce, v.expiresAfter)).not.toEqual(original);
      expect(() => canonicalAction({ ...action, builder: { b: key.address, f: 10 } })).toThrow();
      action.orders[0]!.p = '60000.0';
      expect(() => canonicalAction(action)).toThrow();
    }
  });
  it('binds prepared journal identity; never allocates another nonce or signs dispatched intents', () => {
    const { intent } = prepareIntent(newJournal(seed.scope), seed, now, new Uint8Array(32));
    const r = reviewPreparedIntent(intent, 'preview-1', now + 60000);
    expect(r.nonce).toBe(intent.nonce);
    expect(r.clientIntentId).toBe(intent.clientIntentId);
    expect(r.action.type === 'order' && r.action.orders[0]!.c).toBe(intent.cloid);
    expect(() =>
      reviewPreparedIntent(markDispatchStarted(intent, now + 1), 'x', now + 60000),
    ).toThrow('INTENT_NOT_PREPARED');
  });
  it.each(['network', 'asset', 'expiry', 'extra'])('rejects invalid review %s', (kind) => {
    const r = review();
    const bad =
      kind === 'network'
        ? { ...r, network: 'mainnet' }
        : kind === 'asset'
          ? { ...r, reference: { ...r.reference, assetId: 7 } }
          : kind === 'expiry'
            ? { ...r, expiresAfter: now + 120001 }
            : { ...r, vaultAddress: key.address };
    expect(() => l1ReviewSchema.parse(bad)).toThrow();
  });
});
describe('wallet signing lifetime and single-use result', () => {
  it('verifies real ECDSA and allows one in-memory consume; no network or journal access', async () => {
    const f = fixture(),
      r = review();
    const result = await f.signer.signL1(r, () => r);
    expect(JSON.stringify(result)).toBe('{}');
    expect(f.signer.getSnapshot().status).toBe('verified');
    expect(result.consume()).toMatchObject({
      action: r.action,
      nonce: now,
      expiresAfter: now + 60000,
    });
    expect(() => result.consume()).toThrow('SIGNATURE_ALREADY_CONSUMED');
    expect(f.requests.map((q) => q.method)).toEqual([
      'eth_accounts',
      'eth_chainId',
      'eth_signTypedData_v4',
      'eth_accounts',
      'eth_chainId',
    ]);
    expect(f.requests[2]!.params![0]).toBe(key.address.toLowerCase());
    f.signer.dispose();
  });
  it.each([4001, 100002, 200001, 4200, -32601, 200002, -32002, 123])(
    'handles wallet error %i without fallback/retry',
    async (code) => {
      const f = fixture(),
        r = review();
      f.handler(async () => {
        throw { code, message: 'sensitive provider details' };
      });
      const expected = [4001, 100002, 200001].includes(code)
        ? 'SIGNATURE_REJECTED'
        : [4200, -32601, 200002].includes(code)
          ? 'TYPED_DATA_UNSUPPORTED'
          : code === -32002
            ? 'WALLET_REQUEST_PENDING'
            : 'WALLET_SIGNING_FAILED';
      await expect(f.signer.signL1(r, () => r)).rejects.toMatchObject({
        code: expected,
        message: expected,
      });
      expect(f.requests.filter((q) => q.method.startsWith('eth_sign'))).toHaveLength(1);
    },
  );
  it.each(['cancel', 'account-event', 'dispose', 'expiry'])(
    'discards late signature after %s and locks the outstanding provider',
    async (kind) => {
      vi.useFakeTimers();
      const f = fixture(),
        r = review();
      let resolve!: (value: string) => void;
      f.handler(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      const outcome = f.signer.signL1(r, () => r).catch((error: Error) => error.message);
      await flush();
      expect(resolve).toBeTypeOf('function');
      const another = new ExecutionSigner(f.binding, () => now);
      await expect(another.signL1(r, () => r)).rejects.toThrow('WALLET_REQUEST_PENDING');
      if (kind === 'cancel') f.signer.cancel();
      else if (kind === 'account-event') f.invalidate();
      else if (kind === 'dispose') f.signer.dispose();
      else {
        f.clock(now + 60000);
        await vi.advanceTimersByTimeAsync(60000);
      }
      expect(await outcome).not.toBe('verified');
      await expect(another.signL1(r, () => r)).rejects.toThrow('WALLET_REQUEST_PENDING');
      resolve(vectors.vectors[0]!.signature);
      await flush();
      expect(f.signer.getSnapshot().status).not.toBe('verified');
      expect(f.requests.filter((q) => q.method === 'eth_signTypedData_v4')).toHaveLength(1);
    },
  );
  it.each([
    'account',
    'chain',
    'market',
    'metadata',
    'preview',
    'draft',
    'nonce',
    'wallet',
    'network',
  ])('rejects changed %s while wallet prompt is pending', async (kind) => {
    const f = fixture();
    let r = review();
    f.handler(async (raw) => {
      if (kind === 'account') f.changeAccount('0x' + '2'.repeat(40));
      else if (kind === 'chain') f.changeChain('0x1');
      else if (kind === 'market') r.reference.key.coin = 'ETH';
      else if (kind === 'metadata') r.reference.revision = 'b'.repeat(64);
      else if (kind === 'preview') r.contextRevision = 'preview-2';
      else if (kind === 'draft' && r.action.type === 'order') r.action.orders[0]!.s = '0.002';
      else if (kind === 'nonce') r.nonce++;
      else if (kind === 'wallet') r.walletId = 'other';
      else r = { ...r, network: 'mainnet' } as unknown as L1Review;
      return key.signTypedData(JSON.parse(raw) as TypedDataDefinition);
    });
    await expect(f.signer.signL1(r, () => r)).rejects.toThrow();
    expect(f.signer.getSnapshot().status).toBe('error');
  });
  it.each(['account', 'expiry', 'draft', 'cancel'])(
    'rechecks %s when consuming an already returned signature',
    async (kind) => {
      const f = fixture(),
        r = review();
      const signed = await f.signer.signL1(r, () => r);
      if (kind === 'account') f.invalidate();
      else if (kind === 'expiry') f.clock(now + 60000);
      else if (kind === 'draft') r.contextRevision = 'new';
      else f.signer.cancel();
      expect(() => signed.consume()).toThrow();
    },
  );
  it('rejects another signer and malformed signatures', async () => {
    const f = fixture(),
      r = review();
    const other = privateKeyToAccount(('0x' + '0'.repeat(63) + '2') as `0x${string}`);
    f.handler((raw) => other.signTypedData(JSON.parse(raw) as TypedDataDefinition));
    await expect(f.signer.signL1(r, () => r)).rejects.toThrow('SIGNER_MISMATCH');
    for (const value of [
      null,
      {},
      '0x123',
      '0x' + '0'.repeat(130),
      vectors.vectors[0]!.signature.slice(0, -2) + '29',
    ])
      expect(() => normalizeSignature(value)).toThrow('INVALID_SIGNATURE');
    const signature = vectors.vectors[0]!.signature;
    expect(
      normalizeSignature(
        signature.slice(0, -2) +
          (parseInt(signature.slice(-2), 16) - 27).toString(16).padStart(2, '0'),
      ),
    ).toBe(signature);
  });
  it('probe verifies address, has a different domain/type, and never returns its signature', async () => {
    const f = fixture('0x38');
    expect(await f.signer.checkCompatibility('http://127.0.0.1:3150')).toEqual({
      kind: 'eip712_compatibility_only',
      verified: true,
    });
    const data = JSON.parse(f.requests[2]!.params![1] as string);
    expect(data.domain).toMatchObject({ name: 'StockPerp Wallet Check', chainId: 56 });
    expect(data.primaryType).toBe('WalletCheck');
    expect(data.message.network).toBe('testnet');
    expect(data.message).not.toHaveProperty('connectionId');
  });
  it.each(['0x1', '0x38', '0xa4b1', '0x00038'])(
    'generic probe uses the connected chain %s and a strict wallet accepts it',
    async (chainId) => {
      const f = fixture(chainId);
      f.handler(async (raw) => {
        const data = JSON.parse(raw);
        if (BigInt(data.domain.chainId) !== BigInt(chainId)) throw { code: -32602 };
        expect(data.primaryType).toBe('WalletCheck');
        expect(data.domain.name).toBe('StockPerp Wallet Check');
        return key.signTypedData(data as TypedDataDefinition);
      });
      await expect(f.signer.checkCompatibility('http://127.0.0.1:3150')).resolves.toMatchObject({
        verified: true,
      });
      expect(f.requests.some((r) => r.method === 'wallet_switchEthereumChain')).toBe(false);
    },
  );
  it.each(['0x0', '0x20000000000000', '56', 'unknown'])(
    'invalid or unsafe wallet chain %s cannot reach signing',
    async (chainId) => {
      const f = fixture(chainId);
      await expect(f.signer.checkCompatibility('http://127.0.0.1:3150')).rejects.toThrow(
        'WALLET_CHAIN_UNSUPPORTED',
      );
      expect(f.requests).toHaveLength(0);
    },
  );
  it.each(['0x38', '0x1', '0xa4b1'])(
    'L1 domain stays 1337 and an incompatible current chain %s fails before any signature prompt',
    async (chainId) => {
      const f = fixture(chainId),
        r = review();
      expect(buildL1TypedData(r.action, r.nonce, r.expiresAfter).domain.chainId).toBe(1337);
      await expect(f.signer.signL1(r, () => r)).rejects.toThrow('L1_WALLET_CHAIN_UNSUPPORTED');
      expect(f.requests.map((r) => r.method)).toEqual(['eth_accounts', 'eth_chainId']);
    },
  );
  it('rejects a probe signature made for the old 1337 chain and checks chain stability after signing', async () => {
    const f = fixture('0x38');
    f.handler((raw) => {
      const data = JSON.parse(raw);
      data.domain.chainId = 1337;
      return key.signTypedData(data as TypedDataDefinition);
    });
    await expect(f.signer.checkCompatibility('http://127.0.0.1:3150')).rejects.toThrow(
      'SIGNER_MISMATCH',
    );
    const changed = fixture('0x38');
    changed.handler((raw) => {
      changed.changeChain('0x1');
      return key.signTypedData(JSON.parse(raw) as TypedDataDefinition);
    });
    await expect(changed.signer.checkCompatibility('http://127.0.0.1:3150')).rejects.toThrow(
      'WALLET_CHAIN_CHANGED',
    );
  });
});
describe('wallet RPC allowlists', () => {
  it.each([
    'personal_sign',
    'eth_sign',
    'eth_sendTransaction',
    'wallet_switchEthereumChain',
    'wallet_addEthereumChain',
    'eth_signTypedData',
    'eth_signTypedData_v3',
  ])('rejects %s before provider access', async (method) => {
    const provider = { request: vi.fn() };
    await expect(createTestnetWalletProvider(provider).request({ method })).rejects.toThrow(
      'WALLET_METHOD_NOT_ALLOWED',
    );
    expect(provider.request).not.toHaveBeenCalled();
  });
  it.each(['mainnet', 'chain', 'contract', 'extra', 'type', 'domain', 'params'])(
    'rejects tampered %s typed payload before provider access; S1 rejects even valid S2 payload',
    async (kind) => {
      const provider = { request: vi.fn() };
      const data = JSON.parse(JSON.stringify(buildL1TypedData(review().action, now, now + 60000)));
      if (kind === 'mainnet') data.message.source = 'a';
      if (kind === 'chain') data.domain.chainId = 42161;
      if (kind === 'contract') data.domain.verifyingContract = key.address;
      if (kind === 'extra') data.message.builder = true;
      if (kind === 'type') data.types.Agent[0].type = 'bytes32';
      if (kind === 'domain') data.domain.name = 'Permit2';
      const request = {
        method: 'eth_signTypedData_v4',
        params: [key.address, JSON.stringify(data), ...(kind === 'params' ? ['extra'] : [])],
      };
      await expect(createTestnetWalletProvider(provider).request(request)).rejects.toThrow();
      await expect(
        s1Read(provider).request({
          method: 'eth_signTypedData_v4',
          params: [
            key.address,
            JSON.stringify(buildL1TypedData(review().action, now, now + 60000)),
          ],
        }),
      ).rejects.toThrow();
      expect(provider.request).not.toHaveBeenCalled();
    },
  );
});
