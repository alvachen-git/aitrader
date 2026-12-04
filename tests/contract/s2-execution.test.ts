import { describe, expect, it } from 'vitest';
import {
  cancelActionSchema,
  cancelByCloidActionSchema,
  classifyWireStatus,
  decodeExecutionResponse,
  executionActionSchema,
  executionEnvelopeSchema,
  executionEventSchema,
  executionSubscriptionSchema,
  orderActionSchema,
  orderStatusRequestSchema,
  orderStatusResponseSchema,
  recoveryRequestSchema,
} from '../../packages/execution-domain/src';
import fixture from '../fixtures/synthetic/execution/responses.json';

const cloid = '0x00000000000000000000000000000001';
const user = '0x0000000000000000000000000000000000000001';
const order = {
  a: 750002,
  b: true,
  p: '123.45',
  s: '0.125',
  r: false,
  t: { limit: { tif: 'Gtc' } },
  c: cloid,
};
const action = { type: 'order', orders: [order], grouping: 'na' };
describe('S2-00 outbound wire contracts (inert, no sender)', () => {
  it('accepts a single GTC and reduce-only variant with required cloid', () => {
    expect(orderActionSchema.parse(action)).toEqual(action);
    expect(
      orderActionSchema.parse({ ...action, orders: [{ ...order, b: false, r: true }] }).orders[0]!
        .r,
    ).toBe(true);
  });
  it.each(['0', '-1', '1e3', '001', '1.00', '0.010', '.1', 'NaN', '', '1.'])(
    'rejects noncanonical positive wire value %s',
    (p) => {
      expect(orderActionSchema.safeParse({ ...action, orders: [{ ...order, p }] }).success).toBe(
        false,
      );
    },
  );
  it.each([
    { ...action, orders: [] },
    { ...action, orders: [order, order] },
    { ...action, builder: { b: user, f: 10 } },
    { ...action, grouping: 'normalTpsl' },
    { ...action, orders: [{ ...order, c: undefined }] },
    { ...action, orders: [{ ...order, t: { limit: { tif: 'Ioc' } } }] },
    { ...action, orders: [{ ...order, unexpected: true }] },
    { ...action, orders: [{ ...order, a: Number.MAX_SAFE_INTEGER + 1 }] },
    { ...action, orders: [{ ...order, c: '0x1234' }] },
  ])('rejects unsupported or ambiguous payload %#', (value) =>
    expect(executionActionSchema.safeParse(value).success).toBe(false),
  );
  it('validates cancel field names, omits default f and rejects false', () => {
    const cancel = { type: 'cancel', cancels: [{ a: 750002, o: 501 }] };
    expect(cancelActionSchema.parse(cancel)).not.toHaveProperty('f');
    expect(cancelActionSchema.parse({ ...cancel, f: true }).f).toBe(true);
    expect(cancelActionSchema.safeParse({ ...cancel, f: false }).success).toBe(false);
    expect(
      cancelByCloidActionSchema.parse({
        type: 'cancelByCloid',
        cancels: [{ asset: 750002, cloid }],
      }).cancels[0].cloid,
    ).toBe(cloid);
    expect(
      cancelByCloidActionSchema.safeParse({
        type: 'cancelByCloid',
        cancels: [{ a: 750002, c: cloid }],
      }).success,
    ).toBe(false);
  });
  it('validates envelope structurally without accepting vault or URL overrides', () => {
    const envelope = {
      action,
      nonce: 1700000000000,
      signature: { r: '0x' + '1'.repeat(64), s: '0x' + '2'.repeat(64), v: 27 },
    };
    expect(executionEnvelopeSchema.safeParse(envelope).success).toBe(true);
    for (const field of ['vaultAddress', 'url', 'network'])
      expect(executionEnvelopeSchema.safeParse({ ...envelope, [field]: user }).success).toBe(false);
  });
  it('uses oid for numeric IDs and cloids; preserves account and DEX in recovery requests', () => {
    for (const oid of [501, cloid])
      expect(orderStatusRequestSchema.parse({ type: 'orderStatus', user, oid }).oid).toBe(oid);
    expect(orderStatusRequestSchema.safeParse({ type: 'orderStatus', user, cloid }).success).toBe(
      false,
    );
    expect(
      recoveryRequestSchema.parse({ type: 'frontendOpenOrders', user, dex: 'xyz' }),
    ).toHaveProperty('dex', 'xyz');
    expect(
      recoveryRequestSchema.safeParse({ type: 'userFillsByTime', user, startTime: 2, endTime: 1 })
        .success,
    ).toBe(false);
    expect(
      executionSubscriptionSchema.safeParse({ type: 'orderUpdates', user, dex: 'xyz' }).success,
    ).toBe(false);
  });
});

describe('S2-00 responses do not fabricate final execution states', () => {
  it.each(['resting', 'filled', 'itemRejected'] as const)('retains per-order result: %s', (key) => {
    expect(decodeExecutionResponse(fixture[key], 'order')).toMatchObject({
      kind: 'items',
      items: fixture[key].response.data.statuses,
    });
  });
  it('keeps protocol rejection distinct from item rejection', () => {
    expect(decodeExecutionResponse(fixture.protocolRejected, 'order').kind).toBe(
      'protocol_rejected',
    );
    expect(decodeExecutionResponse(fixture.itemRejected, 'order')).toMatchObject({
      kind: 'items',
      items: [{ error: expect.any(String) }],
    });
  });
  it('supports reading mixed upstream results without enabling batch submission', () => {
    expect(decodeExecutionResponse(fixture.mixedBatch, 'order', 2).kind).toBe('items');
    expect(decodeExecutionResponse(fixture.mixedBatch, 'order').kind).toBe('unknown');
  });
  it('distinguishes a cancel response from a cancel/fill race rejection', () => {
    expect(decodeExecutionResponse(fixture.canceled, 'cancel')).toMatchObject({
      items: ['success'],
    });
    expect(decodeExecutionResponse(fixture.cancelRejected, 'cancel')).toMatchObject({
      items: [{ error: expect.any(String) }],
    });
    expect(decodeExecutionResponse(fixture.canceled, 'order').kind).toBe('unknown');
  });
  it.each([
    {},
    null,
    { status: 'ok' },
    { status: 'ok', response: { type: 'order', data: { statuses: ['waitingForFill'] } } },
  ])('treats malformed/future responses as unknown %#', (value) => {
    expect(decodeExecutionResponse(value, 'order')).toEqual({
      kind: 'unknown',
      reason: 'UNRECOGNIZED_RESPONSE',
      raw: value,
    });
  });
  it('unknownOid remains unknown; partial quantity and unknown wire status survive', () => {
    expect(orderStatusResponseSchema.parse(fixture.unknownOid)).toEqual({ status: 'unknownOid' });
    const result = orderStatusResponseSchema.parse(fixture.partialOrder);
    expect(result).toMatchObject({
      order: { status: 'open', order: { origSz: '0.125', sz: '0.075' } },
    });
    const future = {
      ...fixture.partialOrder,
      order: { ...fixture.partialOrder.order, status: 'futureStatus' },
    };
    expect(orderStatusResponseSchema.safeParse(future).success).toBe(true);
    expect(classifyWireStatus('futureStatus')).toBe('unknown');
    expect(classifyWireStatus('filled')).toBe('known');
  });
  it('preserves snapshot identity, fee total and included builderFee without adding them', () => {
    expect(executionEventSchema.parse(fixture.fillSnapshot)).toEqual(fixture.fillSnapshot);
    expect(
      executionEventSchema.safeParse({
        channel: 'orderUpdates',
        data: [fixture.partialOrder.order],
      }).success,
    ).toBe(true);
  });
});
