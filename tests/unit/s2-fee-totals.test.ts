import { expect, it } from 'vitest';
import { addSignedExact, addExact } from '../../packages/execution-domain/src';
it.each([
  ['0.001', '-0.0002', '0.0008'],
  ['-0.001', '0.0002', '-0.0008'],
  ['-1', '-0.2', '-1.2'],
  ['0.1', '-0.100', '0'],
  ['-0', '-0.00', '0'],
  ['9007199254740993.01', '-0.001', '9007199254740993.009'],
])('adds charged fees and rebates exactly: %s + %s', (a, b, expected) => {
  expect(addSignedExact(a!, b!)).toBe(expected);
});
it('keeps unsigned order arithmetic strict and rejects malformed signed values', () => {
  expect(() => addExact('1', '-0.1')).toThrow();
  for (const value of ['--1', '-1e2', '-Infinity', '-', '+1'])
    expect(() => addSignedExact('0', value)).toThrow();
});
