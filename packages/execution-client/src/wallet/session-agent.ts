import { BrowserIntentJournal } from '../journal';
import { assertWriteAccess } from '@stockperp/execution-domain';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  executionEnvelopeSchema,
  SESSION_DURATION_MS,
  SESSION_NAME,
  type ApprovalAction,
} from '@stockperp/execution-domain';
import { buildL1TypedData, canonicalAction } from './l1';
import { normalizeSignature } from './signer';
import type { SigningBinding } from './types';

/** Fresh entropy for every session; never exported, logged or written to any storage. */
export class SessionAgent {
  #key: ReturnType<typeof privateKeyToAccount> | null;
  #stop: () => void;
  #approved = false;
  #timer: ReturnType<typeof setTimeout>;
  readonly address: string;
  readonly expiresAt: number;
  constructor(
    readonly binding: SigningBinding,
    readonly now: () => number = Date.now,
  ) {
    this.#key = privateKeyToAccount(generatePrivateKey());
    this.address = this.#key.address.toLowerCase();
    this.expiresAt = now() + SESSION_DURATION_MS;
    this.#stop = binding.onInvalidate(() => this.destroy());
    this.#timer = setTimeout(() => this.destroy(), SESSION_DURATION_MS);
  }
  approval(nonce: number): ApprovalAction {
    assertWriteAccess(this.binding.account);
    this.assert(false);
    return {
      type: 'approveAgent',
      signatureChainId: '0x' + BigInt(this.binding.chainId).toString(16),
      hyperliquidChain: EXECUTION_PROFILE.chain,
      agentAddress: this.address,
      agentName: `${SESSION_NAME} valid_until ${this.expiresAt}`,
      nonce,
    };
  }
  confirmApproval() {
    assertWriteAccess(this.binding.account);
    this.assert(false);
    this.#approved = true;
  }
  get ready() {
    return !!this.#key && this.#approved && this.binding.isCurrent() && this.now() < this.expiresAt;
  }
  assert(approved = true) {
    if (
      !this.#key ||
      !this.binding.isCurrent() ||
      this.now() >= this.expiresAt ||
      (approved && !this.#approved)
    )
      throw new Error('SESSION_UNAVAILABLE');
  }
  destroy() {
    clearTimeout(this.#timer);
    this.#key = null;
    this.#approved = false;
    this.#stop?.();
  }
  async sign(action: unknown, nonce: number, expiresAfter: number) {
    assertWriteAccess(this.binding.account);
    this.assert();
    if (
      expiresAfter > this.expiresAt ||
      expiresAfter <= this.now() ||
      expiresAfter - this.now() > 120_000 ||
      Math.abs(nonce - this.now()) > 60_000
    )
      throw new Error('INVALID_SIGNING_WINDOW');
    if (EXECUTION_PROFILE.trial) {
      await new BrowserIntentJournal().verifyTrialAction(
        this.binding.account,
        action,
        nonce,
        expiresAfter,
        false,
      );
      this.assert();
    }
    const data = buildL1TypedData(action, nonce, expiresAfter);
    const raw = normalizeSignature(
      await this.#key!.signTypedData({
        ...data,
        domain: { ...data.domain, chainId: BigInt(data.domain.chainId) },
        message: { ...data.message, connectionId: data.message.connectionId as `0x${string}` },
      }),
    );
    this.assert();
    return executionEnvelopeSchema.parse({
      action: canonicalAction(action),
      nonce,
      expiresAfter,
      signature: {
        r: raw.slice(0, 66),
        s: '0x' + raw.slice(66, 130),
        v: parseInt(raw.slice(130), 16),
      },
    });
  }
}
