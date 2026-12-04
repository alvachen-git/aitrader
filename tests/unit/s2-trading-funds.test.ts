import { expect, it } from 'vitest';
import { readTradingFunds } from '../../packages/execution-client/src/trading-funds';
const collateral = { name: 'USDC', index: 0 };
const balance = { coin: 'USDC', token: 0, total: '100.0000001', hold: '70' };
it('Unified uses exact unheld Spot funds even when the DEX balance is zero or unavailable', () => {
  for (const perp of [{ withdrawable: '0.0' }, null]) {
    expect(readTradingFunds('unifiedAccount', perp, { balances: [balance] }, collateral)).toEqual({
      mode: 'unified',
      source: 'spot',
      available: '30.0000001',
      total: '100.0000001',
      hold: '70',
    });
  }
});
it('Standard never borrows Spot funds for the selected DEX', () => {
  expect(
    readTradingFunds('disabled', { withdrawable: '0.0' }, { balances: [balance] }, collateral),
  ).toEqual({
    mode: 'standard',
    source: 'perp',
    available: '0.0',
    total: null,
    hold: null,
  });
});
it('an empty USDC balance is zero, and unrelated collateral does not count', () => {
  for (const balances of [[], [{ ...balance, coin: 'USDT', token: 4 }]])
    expect(
      readTradingFunds('unifiedAccount', { withdrawable: '1000' }, { balances }, collateral)
        .available,
    ).toBe('0');
});
it('fully held Spot USDC does not count as free funds', () => {
  expect(
    readTradingFunds(
      'unifiedAccount',
      { withdrawable: '1000' },
      { balances: [{ ...balance, hold: balance.total }] },
      collateral,
    ).available,
  ).toBe('0');
});
it.each(['default', 'portfolioMargin', 'unknown', null])(
  'does not guess account mode %s',
  (mode) => {
    expect(() =>
      readTradingFunds(mode, { withdrawable: '1000' }, { balances: [balance] }, collateral),
    ).toThrow('ACCOUNT_MODE_UNVERIFIED');
  },
);
it.each([
  { balances: [balance, balance] },
  { balances: [{ ...balance, hold: '101' }] },
  { balances: [{ ...balance, token: 2 }] },
  { balances: [{ ...balance, coin: 'USDT' }] },
  { balances: [{ ...balance, total: '-1' }] },
  null,
])('invalid Unified funds never fall back to a DEX balance: %j', (spot) => {
  expect(() =>
    readTradingFunds('unifiedAccount', { withdrawable: '1000' }, spot, collateral),
  ).toThrow('BALANCE_UNVERIFIED');
});
it('does not support other collateral using a USDC calculation', () => {
  expect(() =>
    readTradingFunds('unifiedAccount', null, { balances: [balance] }, { name: 'USDT', index: 4 }),
  ).toThrow('COLLATERAL_UNSUPPORTED');
});
