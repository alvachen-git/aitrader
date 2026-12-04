import { z } from 'zod';
import { orderUpdateSchema, KNOWN_ORDER_STATUSES, compareExact } from '@stockperp/execution-domain';

export type OrderUpdate = z.infer<typeof orderUpdateSchema>;
export function orderState(row: OrderUpdate) {
  const status = row.status;
  if (!(KNOWN_ORDER_STATUSES as readonly string[]).includes(status)) return 'unknown';
  if (status === 'filled') return 'filled';
  if (
    status === 'canceled' ||
    status.endsWith('Canceled') ||
    ['internalCancel', 'scheduledCancel'].includes(status)
  )
    return 'canceled';
  if (status === 'rejected' || status.endsWith('Rejected')) return 'rejected';
  if (status === 'open')
    return compareExact(row.order.sz, row.order.origSz) < 0 ? 'partially_filled' : 'open';
  return 'unknown';
}
export const isClosedOrder = (row: OrderUpdate) =>
  ['filled', 'canceled', 'rejected'].includes(orderState(row));

/** Account-scoped display facts, not balance/position/risk evidence. Terminal states cannot reopen. */
export function mergeOrderUpdates(
  previous: readonly OrderUpdate[],
  incoming: readonly OrderUpdate[],
) {
  const rows = new Map(previous.map((r) => [`${r.order.coin}:${r.order.oid}`, r]));
  for (const row of incoming) {
    const key = `${row.order.coin}:${row.order.oid}`,
      old = rows.get(key);
    if (
      old &&
      (row.statusTimestamp < old.statusTimestamp || (isClosedOrder(old) && !isClosedOrder(row)))
    )
      continue;
    if (old && row.statusTimestamp === old.statusTimestamp && isClosedOrder(old)) continue;
    rows.set(key, row);
  }
  return [...rows.values()]
    .sort((a, b) => b.statusTimestamp - a.statusTimestamp || b.order.oid - a.order.oid)
    .slice(0, 2000);
}
export function decodeHistoricalOrders(input: unknown) {
  const rows = z.array(orderUpdateSchema).max(2000).parse(input);
  if (
    rows.some(
      (r) =>
        r.statusTimestamp > Date.now() + 5000 ||
        r.order.timestamp > Date.now() + 5000 ||
        compareExact(r.order.sz, r.order.origSz) > 0,
    )
  )
    throw new Error('INVALID_ORDER_HISTORY');
  return { rows: mergeOrderUpdates([], rows), atLimit: rows.length === 2000 };
}
