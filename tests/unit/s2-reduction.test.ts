import { expect, it } from 'vitest';
import { reductionQuantity, reductionIssue } from '../../packages/execution-domain/src';
import { positionSchema } from '../../packages/execution-client/src/trading-risk';
it('rounds percent reductions down in decimal space for long and short positions', () => {
  expect(reductionQuantity('-0.00027', 25, 5)).toBe('0.00006');
  expect(reductionQuantity('0.00027', 100, 5)).toBe('0.00027');
  expect(reductionQuantity('0.001', 25, 3)).toBe('0');
  expect(reductionQuantity('123456789.123456', 75, 6)).toBe('92592591.842592');
});
it('enforces existing caps and never silently increases or splits a reduction', () => {
  expect(reductionIssue('1', '0', 3, '200')).toBe('quantity');
  expect(reductionIssue('-1', '1.01', 3, '200')).toBe('exceeds');
  expect(reductionIssue('1', '0.0001', 3, '200')).toBe('precision');
  expect(reductionIssue('1', '0.01', 3, '200')).toBe('minimum');
  expect(reductionIssue('1', '1', 3, '200')).toBe('maximum');
  expect(reductionIssue('-1', '0.5', 3, '200')).toBeNull();
});
it('missing or invalid optional risk fields remain unknown, never fabricated zero', () => {
  const core = { coin: 'BTC', szi: '0.1', entryPx: '60000', leverage: { type: 'cross', value: 5 } };
  expect(positionSchema.parse(core).unrealizedPnl).toBeUndefined();
  expect(
    positionSchema.parse({ ...core, unrealizedPnl: 'NaN', marginUsed: '-1', liquidationPx: '0' }),
  ).toMatchObject({ unrealizedPnl: null, marginUsed: null, liquidationPx: null });
  expect(positionSchema.parse({ ...core, unrealizedPnl: '-1.2345' }).unrealizedPnl).toBe('-1.2345');
});
