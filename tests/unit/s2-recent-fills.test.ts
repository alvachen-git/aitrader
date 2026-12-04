import { expect, test } from 'vitest';
import { decodeRecentFills } from '../../packages/execution-client/src/recent-fills';
import {
  TestnetAccountTransport,
  TestnetPublicTransport,
} from '../../packages/execution-client/src/http';

const fill = {
  coin: 'BTC',
  px: '60001',
  sz: '0.0002',
  side: 'B',
  time: 1700000000000,
  startPosition: '0',
  dir: 'Open Long',
  closedPnl: '0',
  hash: 'synthetic',
  oid: 8001,
  crossed: true,
  fee: '0.00540009',
  tid: 1,
  feeToken: 'USDC',
};
test('recent trades preserve exact price/size/fee, sort newest first and deduplicate by market/order/trade', () => {
  const rows = decodeRecentFills([
    fill,
    { ...fill, tid: 2, time: fill.time + 1, fee: '-0.0001' },
    fill,
    { ...fill, coin: 'xyz:NVDA' },
  ]);
  expect(rows.rows).toHaveLength(3);
  expect(rows.rows[0]?.fee).toBe('-0.0001');
  expect(rows.rows[1]?.sz).toBe('0.0002');
  expect(rows.atLimit).toBe(false);
  expect(
    decodeRecentFills(Array.from({ length: 2000 }, (_, i) => ({ ...fill, tid: i }))).atLimit,
  ).toBe(true);
});
test('malformed, future and oversized recent history are not presented as valid empty history', () => {
  expect(() => decodeRecentFills([{ ...fill, fee: 'oops' }])).toThrow();
  expect(() => decodeRecentFills([{ ...fill, time: Date.now() + 60000 }])).toThrow(
    'INVALID_RECENT_FILL_TIME',
  );
  expect(() => decodeRecentFills(Array(2001).fill(fill))).toThrow();
});
test('recent fills remain scoped to the connected account and unavailable to public readers', async () => {
  const user = '0x' + '1'.repeat(40),
    other = '0x' + '2'.repeat(40);
  await expect(
    new TestnetAccountTransport(user).request({
      type: 'userFills',
      user: other,
      aggregateByTime: false,
    }),
  ).rejects.toThrow('ACCOUNT_SCOPE_MISMATCH');
  await expect(
    new TestnetPublicTransport().request({ type: 'userFills', user, aggregateByTime: false }),
  ).rejects.toThrow();
  await expect(
    new TestnetAccountTransport(user).request({ type: 'userFills', user, aggregateByTime: true }),
  ).rejects.toThrow();
});
