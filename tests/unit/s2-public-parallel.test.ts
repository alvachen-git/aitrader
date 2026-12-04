import { expect, test, vi } from 'vitest';
import { TestnetPublicReader } from '../../packages/execution-client/src/reader';
import {
  TestnetPublicTransport,
  publicRequestSchema,
} from '../../packages/execution-client/src/http';
import { testnetMetadata } from '../helpers/testnet';

test('independent metadata queries start together and each later preview reloads fresh evidence', async () => {
  const fixtures = await testnetMetadata();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = vi
    .spyOn(TestnetPublicTransport.prototype, 'request')
    .mockImplementation(async (input) => {
      const parsed = publicRequestSchema.parse(input);
      await gate;
      const fixture = fixtures.find((f) => JSON.stringify(f.request) === JSON.stringify(parsed));
      if (!fixture) throw new Error('FIXTURE_NOT_FOUND');
      return { ...fixture, request: parsed };
    });
  try {
    const reader = new TestnetPublicReader();
    const signal = new AbortController().signal;
    const first = reader.loadRegistry(signal);
    // No network response has resolved; all four independent requests must already be in flight.
    expect(request).toHaveBeenCalledTimes(4);
    expect(request.mock.calls.every(([, s]) => s === signal)).toBe(true);
    release();
    expect((await first).markets.map((m) => m.reference.key.coin)).toContain('BTC');
    await reader.loadRegistry(signal);
    expect(request).toHaveBeenCalledTimes(8);
  } finally {
    release();
    request.mockRestore();
  }
});
