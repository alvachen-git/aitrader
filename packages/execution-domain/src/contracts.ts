import { z } from 'zod';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { addExact, compareExact, multiplyExact } from './decimal';

export const safeUnsigned = z.number().int().nonnegative().safe();
export const addressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
export const cloidSchema = z.string().regex(/^0x[0-9a-fA-F]{32}$/);
export const decimalSchema = z
  .string()
  .max(128)
  .regex(/^-?(0|[1-9]\d*)(\.\d+)?$/);
export const unsignedDecimalSchema = z
  .string()
  .max(128)
  .regex(/^(0|[1-9]\d*)(\.\d+)?$/);
export const positiveDecimalSchema = unsignedDecimalSchema.refine((v) => /[1-9]/.test(v));
// Wire grammar only: market precision, minimum notional and risk checks belong to S2-02.
export const canonicalPositiveSchema = z
  .string()
  .max(128)
  .regex(/^(0|[1-9]\d*)(\.\d*[1-9])?$/)
  .refine((v) => v !== '0');

const orderRow = z.strictObject({
  a: safeUnsigned,
  b: z.boolean(),
  p: canonicalPositiveSchema,
  s: canonicalPositiveSchema,
  r: z.boolean(),
  t: z.strictObject({ limit: z.strictObject({ tif: z.literal('Gtc') }) }),
  c: cloidSchema,
});
/** Deliberately narrower than the upstream protocol: bounded GTC batches, required cloid, no fee/vault. */
export const orderActionSchema = z.strictObject({
  type: z.literal('order'),
  orders: z
    .array(orderRow)
    .min(1)
    .max(EXECUTION_PROFILE.maxBatchOrders)
    .refine((rows) => new Set(rows.map((r) => r.c.toLowerCase())).size === rows.length)
    .refine((rows) => {
      if (!EXECUTION_PROFILE.maxBatchNotional) return true;
      const opening = rows.filter((row) => !row.r);
      const amount = opening.reduce((sum, row) => addExact(sum, multiplyExact(row.p, row.s)), '0');
      return compareExact(amount, EXECUTION_PROFILE.maxBatchNotional) <= 0;
    }, 'Opening notional exceeds the build limit.'),
  grouping: z.literal('na'),
});
export const cancelActionSchema = z.strictObject({
  type: z.literal('cancel'),
  cancels: z
    .array(z.strictObject({ a: safeUnsigned, o: safeUnsigned }))
    .min(1)
    .max(100)
    .refine((rows) => new Set(rows.map((r) => `${r.a}:${r.o}`)).size === rows.length),
  f: z.literal(true).optional(),
});
export const cancelByCloidActionSchema = z.strictObject({
  type: z.literal('cancelByCloid'),
  cancels: z.tuple([z.strictObject({ asset: safeUnsigned, cloid: cloidSchema })]),
});
export const executionActionSchema = z.discriminatedUnion('type', [
  orderActionSchema,
  cancelActionSchema,
  cancelByCloidActionSchema,
]);
/** Data validation only, not a signer, serializer or transport. Never archive this envelope. */
export const executionEnvelopeSchema = z.strictObject({
  action: executionActionSchema,
  nonce: safeUnsigned,
  signature: z.strictObject({
    r: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    s: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    v: z.union([z.literal(27), z.literal(28)]),
  }),
  expiresAfter: safeUnsigned.optional(),
});

export const orderStatusRequestSchema = z.strictObject({
  type: z.literal('orderStatus'),
  user: addressSchema,
  oid: z.union([safeUnsigned, cloidSchema]),
});
export const recoveryRequestSchema = z.union([
  orderStatusRequestSchema,
  z.strictObject({
    type: z.literal('frontendOpenOrders'),
    user: addressSchema,
    dex: z.enum(['', 'xyz']),
  }),
  z.strictObject({
    type: z.literal('userFills'),
    user: addressSchema,
    aggregateByTime: z.literal(false).optional(),
  }),
  z
    .strictObject({
      type: z.literal('userFillsByTime'),
      user: addressSchema,
      startTime: safeUnsigned,
      endTime: safeUnsigned.optional(),
      aggregateByTime: z.literal(false).optional(),
    })
    .refine((v) => v.endTime === undefined || v.endTime >= v.startTime),
]);
export const executionSubscriptionSchema = z.union([
  z.strictObject({ type: z.literal('orderUpdates'), user: addressSchema }),
  z.strictObject({
    type: z.literal('userFills'),
    user: addressSchema,
    aggregateByTime: z.literal(false).optional(),
  }),
]);

const itemError = z.strictObject({ error: z.string().min(1) });
const orderItem = z.union([
  z.strictObject({ resting: z.looseObject({ oid: safeUnsigned, cloid: cloidSchema.optional() }) }),
  z.strictObject({
    filled: z.looseObject({
      oid: safeUnsigned,
      totalSz: positiveDecimalSchema,
      avgPx: positiveDecimalSchema,
      cloid: cloidSchema.optional(),
    }),
  }),
  itemError,
]);
const outerError = z.looseObject({ status: z.literal('err'), response: z.string().min(1) });
const exchangeResponseSchema = z.union([
  outerError,
  z.looseObject({
    status: z.literal('ok'),
    response: z.looseObject({
      type: z.literal('order'),
      data: z.looseObject({ statuses: z.array(orderItem).min(1) }),
    }),
  }),
  z.looseObject({
    status: z.literal('ok'),
    response: z.looseObject({
      type: z.literal('cancel'),
      data: z.looseObject({ statuses: z.array(z.union([z.literal('success'), itemError])).min(1) }),
    }),
  }),
]);

/** An HTTP 200, unknown shape or mismatched batch must never become an accepted action. */
export function decodeExecutionResponse(raw: unknown, expected: 'order' | 'cancel', count = 1) {
  const parsed = exchangeResponseSchema.safeParse(raw);
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('Invalid expected count.');
  if (!parsed.success) return { kind: 'unknown', reason: 'UNRECOGNIZED_RESPONSE', raw } as const;
  if (parsed.data.status === 'err')
    return { kind: 'protocol_rejected', error: parsed.data.response, raw } as const;
  const response = parsed.data.response;
  if (response.type !== expected || response.data.statuses.length !== count)
    return { kind: 'unknown', reason: 'RESPONSE_MISMATCH', raw } as const;
  return { kind: 'items', items: response.data.statuses, raw } as const;
}

export const openOrderSchema = z.looseObject({
  coin: z.string().min(1),
  side: z.enum(['A', 'B']),
  limitPx: unsignedDecimalSchema,
  sz: unsignedDecimalSchema,
  oid: safeUnsigned,
  timestamp: safeUnsigned,
  origSz: unsignedDecimalSchema,
  cloid: cloidSchema.nullable().optional(),
});
export const orderUpdateSchema = z.looseObject({
  order: openOrderSchema,
  status: z.string().min(1),
  statusTimestamp: safeUnsigned,
});
export const orderStatusResponseSchema = z.union([
  z.looseObject({ status: z.literal('unknownOid') }),
  z.looseObject({ status: z.literal('order'), order: orderUpdateSchema }),
]);
// Preserve unknown wire statuses; this list is a vocabulary, not an order state reducer.
export const KNOWN_ORDER_STATUSES = [
  'open',
  'filled',
  'canceled',
  'triggered',
  'rejected',
  'marginCanceled',
  'vaultWithdrawalCanceled',
  'openInterestCapCanceled',
  'selfTradeCanceled',
  'reduceOnlyCanceled',
  'siblingFilledCanceled',
  'delistedCanceled',
  'liquidatedCanceled',
  'outcomeSettledCanceled',
  'internalCancel',
  'scheduledCancel',
  'tickRejected',
  'minTradeNtlRejected',
  'perpMarginRejected',
  'reduceOnlyRejected',
  'badAloPxRejected',
  'iocCancelRejected',
  'badTriggerPxRejected',
  'marketOrderNoLiquidityRejected',
  'positionIncreaseAtOpenInterestCapRejected',
  'positionFlipAtOpenInterestCapRejected',
  'tooAggressiveAtOpenInterestCapRejected',
  'openInterestIncreaseRejected',
  'insufficientSpotBalanceRejected',
  'oracleRejected',
  'perpMaxPositionRejected',
  'tooManyOpenOrdersRejected',
] as const;
export function classifyWireStatus(status: string): 'known' | 'unknown' {
  return KNOWN_ORDER_STATUSES.some((value) => value === status) ? 'known' : 'unknown';
}
export const fillSchema = z.looseObject({
  coin: z.string().min(1),
  px: positiveDecimalSchema,
  sz: positiveDecimalSchema,
  side: z.enum(['A', 'B']),
  time: safeUnsigned,
  startPosition: decimalSchema,
  dir: z.string().min(1),
  closedPnl: decimalSchema,
  hash: z.string().min(1),
  oid: safeUnsigned,
  crossed: z.boolean(),
  fee: decimalSchema,
  tid: safeUnsigned,
  feeToken: z.string().min(1),
  builderFee: unsignedDecimalSchema.optional(),
});
export const fillsSchema = z.array(fillSchema);
export const executionEventSchema = z.union([
  z.looseObject({ channel: z.literal('orderUpdates'), data: z.array(orderUpdateSchema) }),
  z.looseObject({
    channel: z.literal('userFills'),
    data: z.looseObject({
      user: addressSchema,
      isSnapshot: z.boolean().optional(),
      fills: fillsSchema,
    }),
  }),
]);
export const EXECUTION_FAILURE_KINDS = [
  'transport_unknown',
  'protocol_rejected',
  'item_rejected',
  'unrecognized_response',
] as const;
