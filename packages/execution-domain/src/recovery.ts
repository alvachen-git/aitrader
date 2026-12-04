import { z } from 'zod';
import {
  fillsSchema,
  openOrderSchema,
  orderStatusResponseSchema,
  classifyWireStatus,
} from './contracts';
import { addExact, compareExact, normalizeDecimalInput, subtractExact } from './decimal';
import { immutable } from './draft';
import {
  executionScopeKey,
  intentSchema,
  storedFillSchema,
  type ExecutionScope,
  type PendingIntent,
} from './intent';

export type RecoveryEvidence = {
  scope: ExecutionScope;
  clientIntentId: string;
  cloid: string;
  observedAtMs: number;
  status: unknown;
  openOrders: unknown;
  fills: unknown;
};
export function unknownRecovery(intent: PendingIntent, reason: string, now: number): PendingIntent {
  if (intent.dispatchStartedAtMs === null) throw new Error('INTENT_NOT_DISPATCHED');
  return immutable(
    intentSchema.parse({
      ...intent,
      phase: 'unknown',
      reason,
      updatedAtMs: Math.max(now, intent.updatedAtMs),
      revision: intent.revision + 1,
      recoveryToken: null,
    }),
  );
}
/** Merge facts conservatively. Absence/unknownOid never proves non-submission. Never returns a retry action. */
export function reconcileIntent(input: PendingIntent, evidence: RecoveryEvidence): PendingIntent {
  const intent = intentSchema.parse(input);
  if (intent.dispatchStartedAtMs === null) throw new Error('INTENT_NOT_DISPATCHED');
  const unresolved = (reason: string) =>
    unknownRecovery(
      intent,
      reason,
      Math.max(
        intent.updatedAtMs,
        Number.isSafeInteger(evidence.observedAtMs) ? evidence.observedAtMs : 0,
      ),
    );
  try {
    if (
      executionScopeKey(evidence.scope) !== executionScopeKey(intent.seed.scope) ||
      evidence.clientIntentId !== intent.clientIntentId ||
      evidence.cloid !== intent.cloid
    )
      return unresolved('RECOVERY_SCOPE_MISMATCH');
    if (!Number.isSafeInteger(evidence.observedAtMs) || evidence.observedAtMs < intent.updatedAtMs)
      return unresolved('RECOVERY_TIME_INVALID');
    const status = orderStatusResponseSchema.parse(evidence.status),
      opens = z.array(openOrderSchema).parse(evidence.openOrders),
      fills = fillsSchema.parse(evidence.fills);
    const side = intent.seed.draft.side === 'buy' ? 'B' : 'A',
      coin = intent.seed.reference.key.coin,
      quantity = intent.seed.draft.quantity;
    const order = status.status === 'order' ? status.order.order : null;
    const matchingOpens = opens.filter(
      (o) =>
        o.cloid?.toLowerCase() === intent.cloid ||
        (intent.oid !== null && o.oid === intent.oid) ||
        (order && o.oid === order.oid),
    );
    if (matchingOpens.length > 1) return unresolved('DUPLICATE_ORDER_IDENTITY');
    const open = matchingOpens[0];
    const identity = (o: z.infer<typeof openOrderSchema>) =>
      o.coin === coin &&
      o.side === side &&
      compareExact(o.origSz, quantity) === 0 &&
      compareExact(o.limitPx, intent.seed.draft.price) === 0 &&
      compareExact(o.sz, quantity) <= 0 &&
      (o.cloid?.toLowerCase() === intent.cloid ||
        (intent.oid !== null && o.oid === intent.oid && !o.cloid)) &&
      (intent.oid === null || o.oid === intent.oid) &&
      (o.reduceOnly === undefined || o.reduceOnly === intent.seed.draft.reduceOnly) &&
      o.timestamp >= Math.max(0, intent.createdAtMs - 120_000) &&
      o.timestamp <= evidence.observedAtMs;
    if ((order && !identity(order)) || (open && !identity(open)))
      return unresolved('ORDER_IDENTITY_MISMATCH');
    if (order && open && (order.oid !== open.oid || compareExact(order.sz, open.sz) !== 0))
      return unresolved('ORDER_SOURCES_CONFLICT');
    const oid = order?.oid ?? open?.oid ?? intent.oid;
    const merged = new Map(intent.fills.map((f) => [`${f.coin}:${f.oid}:${f.tid}`, f]));
    for (const f of fills) {
      if (oid === null || f.oid !== oid || f.coin !== coin) continue;
      if (
        f.side !== side ||
        f.time < Math.max(0, intent.createdAtMs - 120_000) ||
        f.time > evidence.observedAtMs
      )
        return unresolved('FILL_IDENTITY_MISMATCH');
      const row = storedFillSchema.parse({
        coin: f.coin,
        oid: f.oid,
        tid: f.tid,
        time: f.time,
        sz: normalizeDecimalInput(f.sz),
        fee: f.fee,
        feeToken: f.feeToken,
        ...(f.builderFee !== undefined ? { builderFee: f.builderFee } : {}),
      });
      const key = `${row.coin}:${row.oid}:${row.tid}`,
        old = merged.get(key);
      if (old && JSON.stringify(old) !== JSON.stringify(row))
        return unresolved('CONFLICTING_FILL_REPLAY');
      merged.set(key, row);
    }
    const stored = [...merged.values()].sort((a, b) => a.time - b.time || a.tid - b.tid);
    let total = '0';
    for (const f of stored) total = addExact(total, f.sz);
    if (compareExact(total, quantity) > 0) return unresolved('FILL_QUANTITY_CONFLICT');
    let known = compareExact(total, intent.filledSize) > 0 ? total : intent.filledSize;
    if ((status.status === 'order' && status.order.status === 'open') || open) {
      const lowerBound = subtractExact(quantity, (order ?? open)!.sz);
      if (compareExact(lowerBound, known) > 0) known = lowerBound;
    }
    const wire = status.status === 'order' ? status.order.status : null;
    let phase: PendingIntent['phase'] = 'unknown',
      reason = 'UNKNOWN_OID_NOT_PROOF';
    if (
      status.status === 'order' &&
      (status.order.statusTimestamp > evidence.observedAtMs ||
        status.order.statusTimestamp < status.order.order.timestamp)
    )
      return unresolved('STATUS_TIME_INVALID');
    if (wire && classifyWireStatus(wire) === 'unknown') reason = 'UNKNOWN_WIRE_STATUS';
    else if (wire === 'filled') {
      phase = 'filled';
      known = quantity;
      reason = 'STATUS_FILLED';
    } else if (wire === 'open' || (!wire && open)) {
      phase = known === '0' ? 'open' : 'partially_filled';
      reason = 'ORDER_PRESENT';
    } else if (
      wire === 'canceled' ||
      wire?.endsWith('Canceled') ||
      ['internalCancel', 'scheduledCancel'].includes(wire ?? '')
    ) {
      phase = 'canceled';
      reason = 'STATUS_CANCELED';
    } else if (wire === 'rejected' || wire?.endsWith('Rejected')) {
      phase = 'rejected';
      reason = 'STATUS_REJECTED';
    }
    if (compareExact(total, quantity) === 0) {
      phase = 'filled';
      known = quantity;
      reason = 'FILLS_COMPLETE';
    }
    const conflict =
      (open && !['open', 'partially_filled'].includes(phase)) ||
      (wire === 'open' && (!open || compareExact(known, quantity) === 0)) ||
      (phase === 'rejected' && known !== '0') ||
      (['filled', 'canceled', 'rejected'].includes(intent.phase) &&
        phase !== intent.phase &&
        !(intent.phase === 'canceled' && phase === 'filled'));
    if (conflict) {
      phase = 'unknown';
      reason = 'ORDER_SOURCES_CONFLICT';
    }
    // Unknown source enums remain unknown even if another source suggests a terminal state.
    if (wire && classifyWireStatus(wire) === 'unknown') {
      phase = 'unknown';
      reason = 'UNKNOWN_WIRE_STATUS';
    }
    return immutable(
      intentSchema.parse({
        ...intent,
        oid,
        phase,
        reason,
        filledSize: known,
        fills: stored,
        updatedAtMs: evidence.observedAtMs,
        revision: intent.revision + 1,
        recoveryToken: null,
      }),
    );
  } catch {
    return unresolved('INVALID_RECOVERY_RESPONSE');
  }
}
