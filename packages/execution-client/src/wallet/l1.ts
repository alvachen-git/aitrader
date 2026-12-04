import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { createL1ActionHash } from '@nktkas/hyperliquid/signing';
import { z } from 'zod';
import {
  addressSchema,
  intentIdSchema,
  executionActionSchema,
  intentSchema,
  safeUnsigned,
  testnetReferenceSchema,
  type PendingIntent,
} from '@stockperp/execution-domain';
import { AGENT_FIELDS, DOMAIN_FIELDS, SIGNING_DOMAIN, l1TypedDataSchema } from './typed-data';

export const l1ReviewSchema = z
  .strictObject({
    network: z.literal(EXECUTION_PROFILE.network),
    walletId: z.string().min(1).max(128),
    account: addressSchema.transform((v) => v.toLowerCase()),
    reference: testnetReferenceSchema,
    contextRevision: z.string().min(1).max(256),
    clientIntentId: intentIdSchema,
    nonce: safeUnsigned,
    expiresAfter: safeUnsigned,
    action: executionActionSchema,
  })
  .superRefine((review, ctx) => {
    const action = review.action;
    if ((action.type === 'order' ? action.orders : action.cancels).length !== 1)
      ctx.addIssue({ code: 'custom', message: 'SINGLE_REVIEW_ONLY' });
    const asset =
      action.type === 'order'
        ? action.orders[0]!.a
        : action.type === 'cancel'
          ? action.cancels[0]!.a
          : action.cancels[0]!.asset;
    if (asset !== review.reference.assetId)
      ctx.addIssue({ code: 'custom', message: 'ASSET_MISMATCH' });
    if (review.expiresAfter <= review.nonce || review.expiresAfter - review.nonce > 120_000)
      ctx.addIssue({ code: 'custom', message: 'INVALID_SIGNING_WINDOW' });
  });
export type L1Review = z.infer<typeof l1ReviewSchema>;

/** Zod rebuilds fields in the official wire order, independent of caller insertion order.
 * Omitted f must remain omitted; no undefined value is passed to msgpack. */
export function canonicalAction(input: unknown) {
  const action = executionActionSchema.parse(input);
  if (action.type === 'cancel' && action.f === undefined)
    return { type: action.type, cancels: action.cancels };
  return action;
}
export function buildL1TypedData(action: unknown, nonce: number, expiresAfter: number) {
  const connectionId = createL1ActionHash({
    action: canonicalAction(action),
    nonce: safeUnsigned.parse(nonce),
    expiresAfter: safeUnsigned.parse(expiresAfter),
  });
  // No SDK signL1Action default, network argument or vault option is exposed.
  return l1TypedDataSchema.parse({
    domain: SIGNING_DOMAIN,
    types: { EIP712Domain: DOMAIN_FIELDS, Agent: AGENT_FIELDS },
    primaryType: 'Agent',
    message: { source: EXECUTION_PROFILE.source, connectionId },
  });
}
/** The journal is still the sole nonce allocator. No private keys or signatures enter it. */
export function reviewPreparedIntent(
  input: PendingIntent,
  contextRevision: string,
  expiresAfter: number,
): L1Review {
  const intent = intentSchema.parse(input);
  if (intent.phase !== 'prepared' || intent.dispatchStartedAtMs !== null)
    throw new Error('INTENT_NOT_PREPARED');
  const { seed } = intent;
  return l1ReviewSchema.parse({
    network: seed.scope.network,
    account: seed.scope.account,
    walletId: seed.walletId,
    reference: seed.reference,
    contextRevision,
    clientIntentId: intent.clientIntentId,
    nonce: intent.nonce,
    expiresAfter,
    action: {
      type: 'order',
      orders: [
        {
          a: seed.reference.assetId,
          b: seed.draft.side === 'buy',
          p: seed.draft.price,
          s: seed.draft.quantity,
          r: seed.draft.reduceOnly,
          t: { limit: { tif: 'Gtc' } },
          c: intent.cloid,
        },
      ],
      grouping: 'na',
    },
  });
}
