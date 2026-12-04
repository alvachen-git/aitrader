import type { DraftInput, IntentJournal } from '@stockperp/execution-domain';
import { subtractExact } from '@stockperp/execution-domain';
import { orderState, type OrderUpdate } from '@stockperp/execution-client';

export type FeedbackPhase =
  | 'throttled'
  | 'queued'
  | 'withdrawn'
  | 'checking'
  | 'sending'
  | 'confirming'
  | 'open'
  | 'partially_filled'
  | 'filled'
  | 'canceled'
  | 'rejected'
  | 'failed';
export type FeedbackOperation = {
  id: string;
  kind: 'submit' | 'cancel';
  coin: string;
  draft: DraftInput;
  phase: FeedbackPhase;
  started: number;
  updated: number;
  intentId?: string;
  queueId?: string;
  cloid?: string;
  cancelId?: string;
  oid?: number | undefined;
  error?: string;
  dismissed?: boolean;
};
export const inFlight = (phase: FeedbackPhase) =>
  ['queued', 'throttled', 'checking', 'sending', 'confirming'].includes(phase);
export const terminal = (phase: FeedbackPhase) =>
  ['filled', 'canceled', 'rejected', 'failed', 'withdrawn'].includes(phase);

/** A scoped exchange report can precede the POST reply; match the original order, never the draft. */
export function applyOrderReports(
  op: FeedbackOperation,
  reports: readonly OrderUpdate[],
): FeedbackOperation {
  if (terminal(op.phase)) return op;
  const row = reports.find(
    (r) =>
      r.order.coin === op.coin &&
      (r.order.oid === op.oid || (op.kind === 'submit' && op.cloid && r.order.cloid === op.cloid)),
  );
  if (!row) return op;
  const state = orderState(row);
  if (
    state === 'unknown' ||
    (op.kind === 'cancel' && !['canceled', 'filled'].includes(state)) ||
    (op.phase === 'partially_filled' && state === 'open')
  )
    return op;
  if (op.phase === state && op.oid === row.order.oid) return op;
  return { ...op, oid: row.order.oid, phase: state, updated: Date.now() };
}

/** The UI only advances from verified journal facts; no synthetic fill or balance. */
export function reconcileFeedback(
  op: FeedbackOperation,
  journals: IntentJournal[],
): FeedbackOperation {
  if (
    terminal(op.phase) ||
    op.phase === 'throttled' ||
    op.phase === 'queued' ||
    op.phase === 'checking' ||
    op.phase === 'sending'
  )
    return op;
  const intent = journals.flatMap((j) => j.intents).find((i) => i.clientIntentId === op.intentId);
  const cancel = journals.flatMap((j) => j.cancels).find((c) => c.id === op.cancelId);
  const phase = op.kind === 'cancel' ? cancel?.phase : intent?.phase;
  if (
    !phase ||
    phase === 'prepared' ||
    phase === 'unknown' ||
    phase === 'abandoned' ||
    phase === op.phase ||
    (op.phase === 'partially_filled' && phase === 'open')
  )
    return op;
  return { ...op, phase, oid: op.oid ?? intent?.oid ?? undefined, updated: Date.now() };
}
export type VisibleOrder = {
  key: string;
  coin: string;
  oid: number | null;
  side: 'A' | 'B';
  limitPx: string;
  sz: string;
  origSz: string;
  phase: FeedbackPhase;
  operation?: FeedbackOperation;
};
type WireOrder = Omit<VisibleOrder, 'key' | 'phase' | 'operation'> & {
  cloid?: string | null | undefined;
};
export function visibleOrders(
  coin: string,
  orders: WireOrder[],
  operations: FeedbackOperation[],
  journals: IntentJournal[],
  now: number,
  reports: readonly OrderUpdate[] = [],
): VisibleOrder[] {
  const rows = new Map<string, VisibleOrder>();
  const closed = new Set<string>();
  for (const order of orders.filter((o) => o.coin === coin))
    rows.set(String(order.oid), {
      ...order,
      key: String(order.oid),
      phase: order.sz === order.origSz ? 'open' : 'partially_filled',
    });
  for (const row of reports.filter((r) => r.order.coin === coin)) {
    const state = orderState(row),
      key = String(row.order.oid);
    if (state === 'unknown') continue;
    if (terminal(state)) {
      rows.delete(key);
      closed.add(key);
    }
    // Open-order snapshots still own sizes; an older history row cannot resurrect an order.
  }
  for (const op of operations.filter((o) => o.coin === coin)) {
    const intent = journals.flatMap((j) => j.intents).find((i) => i.clientIntentId === op.intentId);
    const cloid = op.cloid ?? intent?.cloid;
    const snapshot = orders.find(
      (o) => o.coin === coin && (o.oid === op.oid || (cloid && o.cloid === cloid)),
    );
    const oid = op.oid ?? snapshot?.oid ?? intent?.oid ?? null;
    const key = oid == null ? op.id : String(oid);
    if (closed.has(key)) continue;
    if (terminal(op.phase) && now - op.updated >= 4000) {
      // Keep a stale dashboard from resurrecting an acknowledged terminal order.
      if (
        op.phase === 'canceled' ||
        op.phase === 'filled' ||
        (op.kind === 'submit' && op.phase === 'rejected')
      )
        rows.delete(key);
      continue;
    }
    const previous = rows.get(key);
    const size = intent
      ? subtractExact(intent.seed.draft.quantity, intent.filledSize)
      : op.draft.quantity;
    rows.set(key, {
      key,
      coin,
      oid,
      side: op.draft.side === 'buy' ? 'B' : 'A',
      limitPx: op.draft.price,
      sz: op.phase === 'filled' ? '0' : (previous?.sz ?? size),
      origSz: previous?.origSz ?? op.draft.quantity,
      phase:
        snapshot && op.kind === 'submit' && inFlight(op.phase)
          ? snapshot.sz === snapshot.origSz
            ? 'open'
            : 'partially_filled'
          : op.phase,
      operation: op,
    });
  }
  return [...rows.values()];
}
