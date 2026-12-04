import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { recoverTypedDataAddress } from 'viem';
import {
  executionEnvelopeSchema,
  approvalEnvelopeSchema,
  approvalActionSchema,
  type ApprovalAction,
} from '@stockperp/execution-domain';
import { buildL1TypedData, canonicalAction, l1ReviewSchema, type L1Review } from './l1';
import { createTestnetWalletProvider } from './policy';
import {
  CHECK_FIELDS,
  CHECK_PURPOSE,
  DOMAIN_FIELDS,
  SIGNING_DOMAIN,
  checkTypedDataSchema,
  buildApprovalTypedData,
  type WalletTypedData,
} from './typed-data';
import type { SigningBinding } from './types';

export type SigningState = {
  status: 'idle' | 'awaiting_signature' | 'verified' | 'cancelled' | 'invalidated' | 'error';
  code: string | null;
};
export class SigningError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'SigningError';
  }
}
const pendingProviders = new WeakSet<object>();
function failure(error: unknown): SigningError {
  if (error instanceof SigningError) return error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
  return new SigningError(
    code === 4001 || code === 100002 || code === 200001
      ? 'SIGNATURE_REJECTED'
      : code === -32002
        ? 'WALLET_REQUEST_PENDING'
        : code === 4200 || code === -32601 || code === 200002
          ? 'TYPED_DATA_UNSUPPORTED'
          : 'WALLET_SIGNING_FAILED',
  );
}
export function normalizeSignature(raw: unknown): `0x${string}` {
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(raw))
    throw new SigningError('INVALID_SIGNATURE');
  let v = parseInt(raw.slice(-2), 16);
  if (v < 2) v += 27;
  if (v !== 27 && v !== 28) throw new SigningError('INVALID_SIGNATURE');
  const r = BigInt('0x' + raw.slice(2, 66)),
    s = BigInt('0x' + raw.slice(66, 130));
  const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  if (r === 0n || r >= order || s === 0n || s > order / 2n)
    throw new SigningError('INVALID_SIGNATURE');
  return (raw.slice(0, -2).toLowerCase() + v.toString(16)) as `0x${string}`;
}

/** One explicit signing request; no RPC fallback, chain switch, HTTP send or retries.
 * Cancelling locally cannot dismiss a native wallet prompt. Its result remains unusable.
 * The provider stays locked until the underlying request settles, even after a timeout. */
export class ExecutionSigner {
  #state: SigningState = { status: 'idle', code: null };
  #generation = 0;
  #disposed = false;
  #cancel: ((reason: SigningError) => void) | null = null;
  #listeners = new Set<() => void>();
  #stop: () => void;
  constructor(
    readonly binding: SigningBinding,
    readonly now: () => number = Date.now,
  ) {
    this.#stop = binding.onInvalidate(() => this.invalidate());
  }
  getSnapshot() {
    return { ...this.#state };
  }
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #set(status: SigningState['status'], code: string | null = null) {
    this.#state = { status, code };
    for (const listener of this.#listeners) listener();
  }
  cancel() {
    this.#generation++;
    this.#cancel?.(new SigningError('SIGNATURE_CANCELLED'));
    this.#set('cancelled', 'SIGNATURE_CANCELLED');
  }
  invalidate() {
    this.#generation++;
    this.#cancel?.(new SigningError('SIGNING_CONTEXT_CHANGED'));
    this.#set('invalidated', 'SIGNING_CONTEXT_CHANGED');
  }
  dispose() {
    this.invalidate();
    this.#disposed = true;
    this.#stop();
    this.#listeners.clear();
  }
  #assert(generation: number, expiresAt: number, context: () => void) {
    if (this.#disposed || generation !== this.#generation || !this.binding.isCurrent())
      throw new SigningError('SIGNING_CONTEXT_CHANGED');
    if (!Number.isSafeInteger(this.now()) || this.now() >= expiresAt)
      throw new SigningError('SIGNATURE_EXPIRED');
    context();
  }
  async #sign(data: WalletTypedData, expiresAt: number, context: () => void) {
    const { binding } = this;
    if (pendingProviders.has(binding.provider)) throw new SigningError('WALLET_REQUEST_PENDING');
    const generation = ++this.#generation;
    this.#assert(generation, expiresAt, context);
    pendingProviders.add(binding.provider);
    this.#set('awaiting_signature');
    const provider = createTestnetWalletProvider(binding.provider);
    const checkWallet = async () => {
      const accounts = await provider.request({ method: 'eth_accounts' });
      this.#assert(generation, expiresAt, context);
      const chain = await provider.request({ method: 'eth_chainId' });
      this.#assert(generation, expiresAt, context);
      if (
        !Array.isArray(accounts) ||
        typeof accounts[0] !== 'string' ||
        accounts[0].toLowerCase() !== binding.account.toLowerCase()
      )
        throw new SigningError('ACCOUNT_CHANGED');
      if (
        typeof chain !== 'string' ||
        !/^0x[0-9a-f]+$/i.test(chain) ||
        BigInt(chain) !== BigInt(binding.chainId)
      )
        throw new SigningError('WALLET_CHAIN_CHANGED');
      // EIP-712 providers may refuse cross-chain signatures. Never rewrite L1's 1337
      // domain or add a fictitious network to make a browser provider accept it.
      if (BigInt(chain) !== BigInt(data.domain.chainId))
        throw new SigningError(
          data.primaryType === 'Agent' ? 'L1_WALLET_CHAIN_UNSUPPORTED' : 'WALLET_CHAIN_CHANGED',
        );
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancellation = new Promise<never>((_, reject) => {
      this.#cancel = reject;
      timer = setTimeout(
        () => reject(new SigningError('SIGNATURE_EXPIRED')),
        Math.max(1, expiresAt - this.now()),
      );
    });
    const work = (async () => {
      await checkWallet();
      const raw = await provider.request({
        method: 'eth_signTypedData_v4',
        params: [binding.account, JSON.stringify(data)],
      });
      this.#assert(generation, expiresAt, context);
      const signature = normalizeSignature(raw);
      let recovered: string;
      try {
        recovered =
          data.primaryType === 'Agent'
            ? await recoverTypedDataAddress({
                ...data,
                domain: { ...data.domain, chainId: BigInt(data.domain.chainId) },
                message: {
                  ...data.message,
                  connectionId: data.message.connectionId as `0x${string}`,
                },
                signature,
              })
            : data.primaryType === 'HyperliquidTransaction:ApproveAgent'
              ? await recoverTypedDataAddress({
                  ...data,
                  domain: { ...data.domain, chainId: BigInt(data.domain.chainId) },
                  message: {
                    ...data.message,
                    agentAddress: data.message.agentAddress as `0x${string}`,
                    nonce: BigInt(data.message.nonce),
                  },
                  signature,
                })
              : await recoverTypedDataAddress({
                  ...data,
                  domain: { ...data.domain, chainId: BigInt(data.domain.chainId) },
                  message: {
                    ...data.message,
                    account: data.message.account as `0x${string}`,
                    challenge: data.message.challenge as `0x${string}`,
                    expiresAt: BigInt(data.message.expiresAt),
                  },
                  signature,
                });
      } catch {
        throw new SigningError('INVALID_SIGNATURE');
      }
      if (recovered.toLowerCase() !== binding.account.toLowerCase())
        throw new SigningError('SIGNER_MISMATCH');
      await checkWallet();
      return signature;
    })().finally(() => pendingProviders.delete(binding.provider));
    try {
      const signature = await Promise.race([work, cancellation]);
      this.#assert(generation, expiresAt, context);
      this.#set('verified');
      return { signature, generation };
    } catch (error) {
      const safe = failure(error);
      if (generation === this.#generation) {
        this.#generation++; // invalidate any late continuation after timeout/error
        this.#set('error', safe.code);
      }
      throw safe;
    } finally {
      clearTimeout(timer);
      this.#cancel = null;
    }
  }
  async checkCompatibility(origin: string) {
    const rawChain = this.binding.chainId;
    if (!/^0x[0-9a-f]+$/i.test(rawChain)) throw new SigningError('WALLET_CHAIN_UNSUPPORTED');
    const chainId = Number(BigInt(rawChain));
    if (!Number.isSafeInteger(chainId) || chainId <= 0)
      throw new SigningError('WALLET_CHAIN_UNSUPPORTED');
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const expiresAt = this.now() + 120_000;
    const data = checkTypedDataSchema.parse({
      domain: { ...SIGNING_DOMAIN, name: 'StockPerp Wallet Check', chainId },
      types: { EIP712Domain: DOMAIN_FIELDS, WalletCheck: CHECK_FIELDS },
      primaryType: 'WalletCheck',
      message: {
        purpose: CHECK_PURPOSE,
        network: EXECUTION_PROFILE.network,
        origin,
        account: this.binding.account,
        challenge: '0x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''),
        expiresAt,
      },
    });
    await this.#sign(data, expiresAt, () => {});
    // Never expose or persist the check signature. This is NOT L1 execution acceptance.
    return Object.freeze({ kind: 'eip712_compatibility_only', verified: true } as const);
  }
  async approveSession(input: ApprovalAction) {
    const action = approvalActionSchema.parse(input);
    const expiresAt = Math.min(action.nonce + 120_000, Number(action.agentName.split(' ').at(-1)));
    const context = () => {
      if (
        BigInt(action.signatureChainId) !== BigInt(this.binding.chainId) ||
        Math.abs(action.nonce - this.now()) > 120_000
      )
        throw new SigningError('SIGNING_CONTEXT_CHANGED');
    };
    const signed = await this.#sign(buildApprovalTypedData(action), expiresAt, context);
    let signature: string | null = signed.signature;
    return Object.freeze({
      consume: () => {
        const raw = signature;
        signature = null;
        this.#assert(signed.generation, expiresAt, context);
        if (!raw) throw new SigningError('SIGNATURE_ALREADY_CONSUMED');
        return approvalEnvelopeSchema.parse({
          action,
          nonce: action.nonce,
          signature: {
            r: raw.slice(0, 66),
            s: '0x' + raw.slice(66, 130),
            v: parseInt(raw.slice(130), 16),
          },
        });
      },
    });
  }
  async signL1(input: L1Review, current: () => L1Review) {
    if (EXECUTION_PROFILE.trial) throw new Error('TRIAL_SCOPE');
    const review = l1ReviewSchema.parse(input);
    const fingerprint = JSON.stringify(review);
    const context = () => {
      const fresh = l1ReviewSchema.safeParse(current());
      if (
        !fresh.success ||
        JSON.stringify(fresh.data) !== fingerprint ||
        review.account !== this.binding.account.toLowerCase() ||
        review.walletId !== this.binding.walletId
      )
        throw new SigningError('SIGNING_CONTEXT_CHANGED');
      if (
        Math.abs(review.nonce - this.now()) > 60_000 ||
        review.expiresAfter - this.now() > 120_000
      )
        throw new SigningError('INVALID_SIGNING_WINDOW');
    };
    const data = buildL1TypedData(review.action, review.nonce, review.expiresAfter);
    const signed = await this.#sign(data, review.expiresAfter, context);
    let signature: string | null = signed.signature;
    // Consume once in memory, rechecking the original review at the future dispatch boundary.
    // S2-05 must still recheck risk and persist markDispatch before the fixed testnet send.
    return Object.freeze({
      consume: () => {
        const value = signature;
        signature = null;
        this.#assert(signed.generation, review.expiresAfter, context);
        if (!value) throw new SigningError('SIGNATURE_ALREADY_CONSUMED');
        return executionEnvelopeSchema.parse({
          action: canonicalAction(review.action),
          nonce: review.nonce,
          expiresAfter: review.expiresAfter,
          signature: {
            r: value.slice(0, 66),
            s: '0x' + value.slice(66, 130),
            v: parseInt(value.slice(130), 16),
          },
        });
      },
    });
  }
}
