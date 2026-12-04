import { expect, it, vi } from 'vitest';

it('shares a rolling public-read budget and releases only expired reservations', async () => {
  vi.resetModules();
  const { reserveDisplayReads } =
    await import('../../packages/execution-client/src/display-budget');
  expect(reserveDisplayReads(26, 1000)).toBe(0);
  expect(reserveDisplayReads(4, 2000)).toBe(0);
  expect(reserveDisplayReads(2, 2000)).toBe(59000);
  expect(reserveDisplayReads(4, 61000)).toBe(0);
  expect(reserveDisplayReads(22, 61000)).toBe(0);
  expect(reserveDisplayReads(2, 61000)).toBe(1000);
  expect(reserveDisplayReads(2, 62000)).toBe(0);
});
