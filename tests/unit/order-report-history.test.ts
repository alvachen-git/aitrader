import { expect, it } from 'vitest';
import {
  decodeHistoricalOrders,
  mergeOrderUpdates,
  orderState,
} from '../../packages/execution-client/src/order-history';
import {
  TestnetAccountTransport,
  TestnetPublicTransport,
} from '../../packages/execution-client/src/http';
import {
  applyOrderReports,
  visibleOrders,
  type FeedbackOperation,
} from '../../packages/trading-ui/src/terminal/operation-feedback';
const row = {
  order: {
    coin: 'BTC',
    oid: 7,
    side: 'B' as const,
    limitPx: '59000',
    sz: '0.0002',
    origSz: '0.0002',
    timestamp: 100,
    cloid: '0x' + 'a'.repeat(32),
  },
  status: 'open',
  statusTimestamp: 101,
};
it('history is bounded, preserves exact values and deduplicates without terminal regression', () => {
  const canceled = { ...row, status: 'canceled', statusTimestamp: 200 };
  expect(decodeHistoricalOrders([row, canceled, row]).rows).toEqual([canceled]);
  expect(mergeOrderUpdates([canceled], [{ ...row, statusTimestamp: 201 }])).toEqual([canceled]);
  expect(
    mergeOrderUpdates([canceled], [{ ...canceled, order: { ...row.order, coin: 'xyz:NVDA' } }]),
  ).toHaveLength(2);
  expect(orderState({ ...row, status: 'futureCanceled' })).toBe('unknown');
  expect(orderState({ ...row, status: 'marginCanceled' })).toBe('canceled');
  expect(() => decodeHistoricalOrders(Array(2001).fill(row))).toThrow();
  expect(() =>
    decodeHistoricalOrders([{ ...row, statusTimestamp: Date.now() + 10_000 }]),
  ).toThrow();
  expect(() => decodeHistoricalOrders([{ ...row, order: { ...row.order, sz: '1' } }])).toThrow();
});
it('history reads require the connected account; public requests cannot acquire them', async () => {
  const user = '0x' + '1'.repeat(40);
  await expect(
    new TestnetPublicTransport().request({ type: 'historicalOrders', user }),
  ).rejects.toThrow();
  await expect(
    new TestnetAccountTransport(user).request({
      type: 'historicalOrders',
      user: '0x' + '2'.repeat(40),
    }),
  ).rejects.toThrow('ACCOUNT_SCOPE_MISMATCH');
});
it('early exchange reports match cloid/coin, remove canceled rows and do not manufacture a fill', () => {
  const op: FeedbackOperation = {
    id: 'ui',
    kind: 'submit',
    coin: 'BTC',
    cloid: row.order.cloid,
    phase: 'sending',
    started: 1,
    updated: 1,
    draft: { side: 'buy', price: '59000', quantity: '0.0002', reduceOnly: false },
  };
  const received = applyOrderReports(op, [row]);
  expect(received).toMatchObject({ oid: 7, phase: 'open' });
  expect(applyOrderReports(op, [{ ...row, order: { ...row.order, coin: 'xyz:NVDA' } }])).toBe(op);
  const canceled = { ...row, status: 'canceled' };
  expect(visibleOrders('BTC', [row.order], [], [], Date.now(), [canceled])).toEqual([]);
  const cancel = { ...received, kind: 'cancel' as const, phase: 'sending' as const };
  expect(applyOrderReports(cancel, [row])).toBe(cancel);
  expect(applyOrderReports(cancel, [{ ...row, status: 'filled' }])).toMatchObject({
    phase: 'filled',
  });
  expect(applyOrderReports({ ...cancel, phase: 'filled' }, [canceled]).phase).toBe('filled');
});
