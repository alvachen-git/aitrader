import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';
import {
  addressSchema,
  canonicalPositiveSchema,
  cloidSchema,
  decimalSchema,
  safeUnsigned,
  unsignedDecimalSchema,
} from './contracts';
import { testnetReferenceSchema } from './environment';
import { immutable } from './draft';
import { compareExact } from './decimal';

export const executionScopeSchema = z.strictObject({
  network: z.literal(EXECUTION_PROFILE.network),
  account: addressSchema.transform((v) => v.toLowerCase()),
  signer: addressSchema.transform((v) => v.toLowerCase()),
});
export type ExecutionScope = z.infer<typeof executionScopeSchema>;
export function executionScopeKey(input: ExecutionScope): string {
  const scope = executionScopeSchema.parse(input);
  return JSON.stringify([scope.network, scope.signer]);
}
export const storedDraftSchema = z.strictObject({
  side: z.enum(['buy', 'sell']),
  price: canonicalPositiveSchema,
  quantity: canonicalPositiveSchema,
  reduceOnly: z.boolean(),
  tif: z.literal('Gtc'),
});
export const intentSeedSchema = z.strictObject({
  scope: executionScopeSchema,
  walletId: z.string().min(1).max(128),
  reference: testnetReferenceSchema,
  draft: storedDraftSchema,
});
export type IntentSeed = z.infer<typeof intentSeedSchema>;
export const intentIdSchema = z.string().regex(/^intent_[a-f0-9]{32}$/);
export const storedFillSchema = z.strictObject({
  coin: z.string().min(1),
  oid: safeUnsigned,
  tid: safeUnsigned,
  time: safeUnsigned,
  sz: canonicalPositiveSchema,
  fee: decimalSchema,
  feeToken: z.string().min(1),
  builderFee: unsignedDecimalSchema.optional(),
});
export const batchIdentitySchema = z
  .strictObject({
    id: z.string().uuid(),
    index: safeUnsigned.max(99),
    count: safeUnsigned.min(2).max(100),
  })
  .refine((v) => v.index < v.count);
export const intentSchema = z
  .strictObject({
    version: z.literal(1),
    clientIntentId: intentIdSchema,
    cloid: cloidSchema,
    seed: intentSeedSchema,
    nonce: safeUnsigned.positive(),
    batch: batchIdentitySchema.optional(),
    createdAtMs: safeUnsigned,
    updatedAtMs: safeUnsigned,
    revision: safeUnsigned,
    phase: z.enum([
      'prepared',
      'unknown',
      'open',
      'partially_filled',
      'filled',
      'canceled',
      'rejected',
      'abandoned',
    ]),
    dispatchStartedAtMs: safeUnsigned.nullable(),
    oid: safeUnsigned.nullable(),
    filledSize: unsignedDecimalSchema,
    fills: z.array(storedFillSchema).max(10_000),
    reason: z.string().max(128),
    recoveryToken: cloidSchema.nullable(),
  })
  .superRefine((v, ctx) => {
    if (compareExact(v.filledSize, v.seed.draft.quantity) > 0 || v.updatedAtMs < v.createdAtMs)
      ctx.addIssue({ code: 'custom', message: 'Invalid journal accounting or time.' });
    if (['prepared', 'abandoned'].includes(v.phase) !== (v.dispatchStartedAtMs === null))
      ctx.addIssue({ code: 'custom', message: 'Invalid dispatch boundary.' });
    if (
      (v.phase === 'filled' && compareExact(v.filledSize, v.seed.draft.quantity) !== 0) ||
      (v.dispatchStartedAtMs !== null && v.dispatchStartedAtMs < v.createdAtMs) ||
      v.fills.some((f) => f.coin !== v.seed.reference.key.coin || f.oid !== v.oid)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid persisted execution facts.' });
  });
export type PendingIntent = z.infer<typeof intentSchema>;
export const cancelRecordSchema = z.strictObject({
  id: intentIdSchema,
  reference: testnetReferenceSchema,
  oid: safeUnsigned,
  nonce: safeUnsigned.positive(),
  batch: batchIdentitySchema.optional(),
  createdAtMs: safeUnsigned,
  phase: z.enum(['prepared', 'unknown', 'canceled', 'rejected', 'filled', 'abandoned']),
  reason: z.string().max(128),
});
export type CancelRecord = z.infer<typeof cancelRecordSchema>;
export const journalSchema = z
  .strictObject({
    version: z.literal(1),
    scope: executionScopeSchema,
    lastNonce: safeUnsigned,
    intents: z.array(intentSchema),
    cancels: z.array(cancelRecordSchema).default([]),
  })
  .superRefine((v, ctx) => {
    const ids = new Set<string>(),
      clo = new Set<string>(),
      nonces = new Map<number, string>();
    const members = new Set<string>();
    const batches = new Map<string, string>();
    const validNonce = (
      row: { nonce: number; batch?: z.infer<typeof batchIdentitySchema> | undefined },
      kind: string,
    ) => {
      const key = row.batch ? `${kind}:${row.batch.id}:${row.batch.count}` : `${kind}:single`;
      const member = `${row.nonce}:${row.batch?.index ?? 0}`;
      const valid =
        !members.has(member) &&
        (!nonces.has(row.nonce) || (row.batch && nonces.get(row.nonce) === key)) &&
        (!row.batch ||
          !batches.has(row.batch.id) ||
          batches.get(row.batch.id) === `${kind}:${row.nonce}:${row.batch.count}`);
      nonces.set(row.nonce, key);
      members.add(member);
      if (row.batch) batches.set(row.batch.id, `${kind}:${row.nonce}:${row.batch.count}`);
      return valid;
    };
    for (const i of v.intents) {
      if (
        executionScopeKey(i.seed.scope) !== executionScopeKey(v.scope) ||
        i.seed.scope.account !== v.scope.account ||
        i.nonce > v.lastNonce ||
        ids.has(i.clientIntentId) ||
        clo.has(i.cloid.toLowerCase()) ||
        !validNonce(i, 'intent')
      )
        ctx.addIssue({ code: 'custom', message: 'Corrupt journal identity.' });
      ids.add(i.clientIntentId);
      clo.add(i.cloid.toLowerCase());
    }
    for (const c of v.cancels) {
      if (c.nonce > v.lastNonce || !validNonce(c, 'cancel') || ids.has(c.id))
        ctx.addIssue({ code: 'custom', message: 'Corrupt cancel identity' });
      ids.add(c.id);
    }
  });
export type IntentJournal = z.infer<typeof journalSchema>;
/** Local drift bound is stricter than the exchange nonce window; no chain-clock assertion. */
export function nextNonce(last: number, now: number): number {
  safeUnsigned.parse(last);
  safeUnsigned.positive().parse(now);
  const nonce = Math.max(now, last + 1);
  if (!Number.isSafeInteger(nonce) || nonce - now > 60_000) throw new Error('NONCE_CLOCK_SKEW');
  return nonce;
}
export function idsFromEntropy(bytes: Uint8Array) {
  if (bytes.length !== 32) throw new Error('ENTROPY_LENGTH');
  const hex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
  return {
    clientIntentId: 'intent_' + hex(bytes.slice(0, 16)),
    cloid: '0x' + hex(bytes.slice(16)),
  };
}
export function newJournal(scope: ExecutionScope): IntentJournal {
  return journalSchema.parse({ version: 1, scope, lastNonce: 0, intents: [] });
}
export function blocksNewOrder(i: PendingIntent): boolean {
  return ['prepared', 'unknown'].includes(i.phase);
}
export function prepareIntent(
  journal: IntentJournal,
  seed: IntentSeed,
  now: number,
  entropy: Uint8Array,
  reservedIntentIds: readonly string[] = [],
): { journal: IntentJournal; intent: PendingIntent } {
  const current = journalSchema.parse(journal),
    parsed = intentSeedSchema.parse(seed),
    ids = idsFromEntropy(entropy);
  if (executionScopeKey(parsed.scope) !== executionScopeKey(current.scope))
    throw new Error('SCOPE_MISMATCH');
  // Conservative account-wide gate, independent of market/revision/side. Risk-management paths are separate.
  if (
    current.intents.some(
      (i) =>
        blocksNewOrder(i) &&
        !reservedIntentIds.includes(i.clientIntentId) &&
        (!parsed.draft.reduceOnly || i.seed.draft.reduceOnly),
    )
  )
    throw new Error('UNRESOLVED_INTENT');
  if (current.intents.length >= 500) throw new Error('JOURNAL_CAPACITY');
  if (current.intents.some((i) => i.clientIntentId === ids.clientIntentId || i.cloid === ids.cloid))
    throw new Error('ID_COLLISION');
  const nonce = nextNonce(current.lastNonce, now);
  const intent = intentSchema.parse({
    version: 1,
    ...ids,
    seed: parsed,
    nonce,
    createdAtMs: now,
    updatedAtMs: now,
    revision: 0,
    phase: 'prepared',
    dispatchStartedAtMs: null,
    oid: null,
    filledSize: '0',
    fills: [],
    reason: 'LOCAL_ONLY_NOT_SENT',
    recoveryToken: null,
  });
  return immutable({
    journal: { ...current, lastNonce: nonce, intents: [...current.intents, intent] },
    intent,
  });
}
/** Commit this transition before any future network send. No send operation exists here. */
export function markDispatchStarted(intent: PendingIntent, now: number): PendingIntent {
  if (intent.phase !== 'prepared') throw new Error('DISPATCH_ALREADY_STARTED_OR_CLOSED');
  safeUnsigned.parse(now);
  if (now < intent.updatedAtMs) throw new Error('CLOCK_MOVED_BACKWARD');
  return immutable(
    intentSchema.parse({
      ...intent,
      phase: 'unknown',
      dispatchStartedAtMs: now,
      updatedAtMs: now,
      revision: intent.revision + 1,
      reason: 'DISPATCH_RESULT_UNKNOWN',
    }),
  );
}
export function abandonPrepared(intent: PendingIntent, now: number): PendingIntent {
  if (intent.phase !== 'prepared') throw new Error('CANNOT_ABANDON_POSSIBLY_SENT_INTENT');
  return immutable(
    intentSchema.parse({
      ...intent,
      phase: 'abandoned',
      updatedAtMs: Math.max(now, intent.updatedAtMs),
      revision: intent.revision + 1,
      reason: 'LOCAL_ONLY_ABANDONED',
    }),
  );
}

/** One signed action owns one nonce; every independently recoverable child keeps its wire index. */
export function prepareIntentBatch(
  journal: IntentJournal,
  seeds: IntentSeed[],
  now: number,
  entropy: Uint8Array[],
  batchId: string,
  covered: readonly string[] = [],
) {
  if (seeds.length < 2 || seeds.length > 100 || entropy.length !== seeds.length)
    throw new Error('BATCH_SIZE');
  if (journal.intents.length + seeds.length > 500) throw new Error('JOURNAL_CAPACITY');
  const nonce = nextNonce(journal.lastNonce, now);
  let current = journal;
  const intents: PendingIntent[] = [];
  for (const [index, seed] of seeds.entries()) {
    const single = prepareIntent(current, seed, now, entropy[index]!, [
      ...covered,
      ...intents.map((i) => i.clientIntentId),
    ]).intent;
    const intent = intentSchema.parse({
      ...single,
      nonce,
      batch: { id: batchId, index, count: seeds.length },
    });
    intents.push(intent);
    current = journalSchema.parse({
      ...current,
      lastNonce: nonce,
      intents: [...current.intents, intent],
    });
  }
  return immutable({ journal: current, intents });
}
