import { expect, it } from 'vitest';
import { classifyAccountMode } from '../../packages/domain/src';
import examples from '../fixtures/synthetic/account-modes.json';
it.each(examples.cases)('maps $raw without guessing the default', ({ raw, expected }) => {
  expect(examples.kind).toBe('synthetic');
  expect(classifyAccountMode(raw)).toBe(expected);
});
it('does not guess an empty mode', () => expect(classifyAccountMode('')).toBe('unknown'));
