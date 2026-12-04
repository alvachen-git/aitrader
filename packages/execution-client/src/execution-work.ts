import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { assertTrialCapacity, assertOwnedTrialOrders } from './trial-guard';
import { z } from 'zod';
import {
  addExact,
  compareExact,
  subtractExact,
  unsignedDecimalSchema,
  executionScopeSchema,
  batchIdentitySchema,
} from '@stockperp/execution-domain';

export const QUEUE_LIMIT = 20;
export const CANCEL_QUEUE_LIMIT = 8;
export const workSchema = z.strictObject({
  id: z.string().uuid(),
  batch: batchIdentitySchema.optional(),
  owner: z.string().uuid(),
  scope: executionScopeSchema,
  kind: z.enum(['order', 'reduce', 'cancel']),
  coin: z.string().min(1),
  pool: z.string().min(1),
  amount: unsignedDecimalSchema,
  trial: z
    .strictObject({
      run: z.string(),
      notional: unsignedDecimalSchema,
      closed: z.boolean().default(false),
      paused: z.boolean().default(false),
      sent: z.boolean().default(false),
      nonce: z.number().safe().optional(),
      asset: z.number().safe().optional(),
      cloid: z.string().optional(),
      buy: z.boolean().optional(),
      price: z.string().optional(),
      size: z.string().optional(),
    })
    .optional(),
  state: z.enum(['queued', 'checking', 'sending', 'settling', 'unknown', 'released']),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  activeUntil: z.number().int().nonnegative().default(0),
  acknowledgedAt: z.number().int().nonnegative().default(0),
  releasedAt: z.number().int().nonnegative().default(0),
  intentId: z.string().nullable().default(null),
  cancelId: z.string().nullable().default(null),
  oid: z.number().int().safe().nonnegative().nullable().default(null),
  terminal: z.boolean().default(false),
});
export type ExecutionWork = z.infer<typeof workSchema>;
export const groupKey = (w: ExecutionWork) => w.batch?.id ?? w.id;
const groupCount = (rows: ExecutionWork[]) => new Set(rows.map(groupKey)).size;
export const priority = (w: ExecutionWork) =>
  w.kind === 'cancel' ? 0 : w.kind === 'reduce' ? 1 : 2;
export const outstanding = (w: ExecutionWork) => w.state !== 'released';
export const waiting = (w: ExecutionWork) => ['queued', 'checking', 'sending'].includes(w.state);
export function releaseWork(w: ExecutionWork, now = Date.now()): ExecutionWork {
  return {
    ...w,
    ...(w.trial && !w.intentId && w.kind === 'order'
      ? { trial: { ...w.trial, closed: true } }
      : {}),
    state: 'released',
    releasedAt: now,
    activeUntil: 0,
  };
}
/** Never expire a possibly sent reservation. A checking worker is fenced before dispatch. */
export function expireWork(rows: ExecutionWork[], now = Date.now()) {
  return rows.map((w) => {
    if (['queued', 'checking'].includes(w.state) && w.expiresAt <= now) return releaseWork(w, now);
    // A crashed/suspended sender must not occupy a lane forever. Its risk remains reserved.
    if (w.state === 'sending' && w.activeUntil <= now)
      return {
        ...w,
        state: 'unknown' as const,
        activeUntil: 0,
        ...(w.trial ? { trial: { ...w.trial, paused: true } } : {}),
      };
    return w;
  });
}
export function reservedFunds(
  rows: readonly ExecutionWork[],
  pool: string,
  fundsAt: number,
  except?: string,
) {
  return rows
    .filter(
      (w) =>
        w.id !== except &&
        (except === undefined || w.batch?.id !== except) &&
        w.pool === pool &&
        (outstanding(w) || w.releasedAt > fundsAt),
    )
    .reduce((sum, w) => addExact(sum, w.amount), '0');
}
export function spendableFunds(available: string, reserved: string) {
  return compareExact(available, reserved) > 0 ? subtractExact(available, reserved) : '0';
}
export function assertBudget(
  rows: ExecutionWork[],
  work: ExecutionWork,
  available: string,
  fundsAt: number,
  now = Date.now(),
) {
  if (fundsAt > now || now - fundsAt > 15_000) throw new Error('PREVIEW_EXPIRED');
  if (work.kind !== 'order') return;
  // An account mode change must not split one collateral budget into two apparent pools.
  if (
    rows.some(
      (w) =>
        outstanding(w) &&
        w.kind === 'order' &&
        w.pool.startsWith('unified:') !== work.pool.startsWith('unified:'),
    )
  )
    throw new Error('PREVIEW_CHANGED');
  if (
    compareExact(
      addExact(reservedFunds(rows, work.pool, fundsAt, work.id), work.amount),
      available,
    ) > 0
  )
    throw new Error('FUNDS_RESERVED');
}
export function admitWork(
  rows: ExecutionWork[],
  input: ExecutionWork,
  available: string,
  fundsAt: number,
  now = Date.now(),
) {
  const work = workSchema.parse(input);
  if (work.expiresAt <= now || work.state !== 'queued') throw new Error('PREVIEW_EXPIRED');
  const old = rows.find((w) => w.id === work.id);
  if (old) throw new Error('DUPLICATE_OPERATION');
  const trial = EXECUTION_PROFILE.trial;
  if (trial) {
    if (
      work.trial?.run !== trial.id ||
      work.coin !== 'BTC' ||
      work.scope.network !== 'mainnet' ||
      !EXECUTION_PROFILE.accounts.includes(work.scope.account)
    )
      throw new Error('TRIAL_SCOPE');
    if (work.kind === 'cancel') assertOwnedTrialOrders(rows, work.scope.account, [work.oid]);
    else {
      if (work.kind !== 'order' || work.batch) throw new Error('TRIAL_SINGLE_ONLY');
      assertTrialCapacity(rows, work.trial.notional, work.scope.account, undefined, now);
    }
  }
  const limit = work.kind === 'cancel' ? CANCEL_QUEUE_LIMIT : QUEUE_LIMIT;
  if (
    groupCount(
      rows.filter(
        (w) =>
          waiting(w) &&
          (w.kind === 'cancel') === (work.kind === 'cancel') &&
          groupKey(w) !== groupKey(work),
      ),
    ) >= limit
  )
    throw new Error('EXECUTION_QUEUE_FULL');
  if (
    work.kind !== 'cancel' &&
    rows.filter((w) => outstanding(w) && w.kind !== 'cancel').length >= 256
  )
    throw new Error('RESERVATION_CAPACITY');
  if (
    work.kind === 'cancel' &&
    rows.some(
      (w) => outstanding(w) && w.kind === 'cancel' && w.coin === work.coin && w.oid === work.oid,
    )
  )
    throw new Error('CANCEL_UNRESOLVED');
  if (
    work.kind === 'reduce' &&
    rows.some((w) => outstanding(w) && w.kind === 'reduce' && w.coin === work.coin)
  )
    throw new Error('EXISTING_REDUCE_ORDER');
  assertBudget(rows, work, available, fundsAt, now);
  return [...rows, work];
}
/** Two normal lanes and one reserved cancellation lane, shared by all tabs through IDB. */
export function claimWork(rows: ExecutionWork[], id: string, now = Date.now()) {
  const target = rows.find((w) => w.id === id);
  if (!target || target.state !== 'queued') throw new Error('QUEUE_REMOVED');
  if (target.expiresAt <= now) throw new Error('QUEUE_EXPIRED');
  const active = rows.filter(
    (w) => ['checking', 'sending'].includes(w.state) && w.activeUntil > now,
  );
  if (
    groupCount(active) >= 3 ||
    (target.kind !== 'cancel' && groupCount(active.filter((w) => w.kind !== 'cancel')) >= 2)
  )
    return null;
  // Cancels use the spare slot; reduce/open jobs cannot occupy it.
  if (target.kind !== 'cancel' && groupCount(active) >= 2) return null;
  const candidates = rows.filter(
    (w) =>
      w.state === 'queued' &&
      (!w.batch || w.batch.index === 0) &&
      w.expiresAt > now &&
      (w.kind === 'cancel' || groupCount(active) < 2),
  );
  candidates.sort(
    (a, b) => priority(a) - priority(b) || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
  if (candidates[0]?.id !== id) return null;
  return {
    ...target,
    state: 'checking' as const,
    activeUntil: target.expiresAt,
  };
}

export function admitBatch(
  rows: ExecutionWork[],
  inputs: ExecutionWork[],
  available: string,
  fundsAt: number,
  now = Date.now(),
) {
  const first = inputs[0];
  if (!first?.batch || inputs.length < 2 || inputs.length > 100 || first.batch.index !== 0)
    throw new Error('BATCH_SIZE');
  if (rows.some((w) => w.batch?.id === first.batch!.id)) throw new Error('DUPLICATE_OPERATION');
  for (const [index, w] of inputs.entries()) {
    if (
      w.batch?.id !== first.batch.id ||
      w.batch.index !== index ||
      w.batch.count !== inputs.length ||
      w.scope.account !== first.scope.account ||
      w.scope.signer !== first.scope.signer ||
      w.owner !== first.owner ||
      w.coin !== first.coin ||
      w.pool !== first.pool ||
      w.kind !== first.kind ||
      w.kind === 'reduce' ||
      w.createdAt !== first.createdAt ||
      w.expiresAt !== first.expiresAt
    )
      throw new Error('BATCH_MISMATCH');
    rows = admitWork(rows, w, available, fundsAt, now);
  }
  return rows;
}
