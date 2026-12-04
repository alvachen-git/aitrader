import { describe, expect, it } from 'vitest';
import {
  abandonPrepared,
  executionScopeKey,
  idsFromEntropy,
  journalSchema,
  markDispatchStarted,
  newJournal,
  nextNonce,
  prepareIntent,
} from '../../packages/execution-domain/src';
import { scope, seed } from '../helpers/execution';
const now = 1800000000000;
describe('persistent intent invariants', () => {
  it('separate 128-bit IDs use all supplied entropy; invalid entropy fails', () => {
    const ids = idsFromEntropy(Uint8Array.from({ length: 32 }, (_, i) => i));
    expect(ids).toEqual({
      clientIntentId: 'intent_000102030405060708090a0b0c0d0e0f',
      cloid: '0x101112131415161718191a1b1c1d1e1f',
    });
    expect(() => idsFromEntropy(new Uint8Array(16))).toThrow();
  });
  it('monotonic same-ms nonce, small rollback, refresh high-water and large skew', () => {
    expect(nextNonce(now, now)).toBe(now + 1);
    expect(nextNonce(now, now - 1000)).toBe(now + 1);
    expect(nextNonce(0, now)).toBe(now);
    expect(() => nextNonce(now, now - 60000)).toThrow('NONCE_CLOCK_SKEW');
    expect(() => nextNonce(Number.MAX_SAFE_INTEGER, now)).toThrow();
  });
  it.each([NaN, Infinity, -1, 0, 1.5])('rejects invalid clock %s', (clock) =>
    expect(() => nextNonce(0, clock)).toThrow(),
  );
  it('writes a minimal normalized intent; pending gate cannot be evaded by market, side or metadata', () => {
    const { journal, intent } = prepareIntent(newJournal(scope), seed, now, new Uint8Array(32));
    expect(intent.nonce).toBe(now);
    expect(intent.phase).toBe('prepared');
    expect(Object.isFrozen(intent)).toBe(true);
    for (const patch of [
      {},
      { draft: { ...seed.draft, side: 'sell' as const } },
      { reference: { ...seed.reference, revision: 'b'.repeat(64) } },
    ])
      expect(() =>
        prepareIntent(journal, { ...seed, ...patch }, now, new Uint8Array(32).fill(1)),
      ).toThrow('UNRESOLVED_INTENT');
    const sent = markDispatchStarted(intent, now + 1);
    expect(sent.phase).toBe('unknown');
    expect(() => abandonPrepared(sent, now + 2)).toThrow();
    expect(() => markDispatchStarted(sent, now + 2)).toThrow();
  });
  it('local abandonment consumes nonce and preserves history; collisions are refused', () => {
    const first = prepareIntent(newJournal(scope), seed, now, new Uint8Array(32));
    const j = { ...first.journal, intents: [abandonPrepared(first.intent, now)] };
    expect(() => prepareIntent(j, seed, now, new Uint8Array(32))).toThrow('ID_COLLISION');
    expect(prepareIntent(j, seed, now, new Uint8Array(32).fill(1)).intent.nonce).toBe(now + 1);
  });
  it('strict schema rejects signatures, mainnet, corrupt identity and counter rollback', () => {
    const { journal } = prepareIntent(newJournal(scope), seed, now, new Uint8Array(32));
    expect(() => journalSchema.parse({ ...journal, signature: {} })).toThrow();
    expect(() => journalSchema.parse({ ...journal, lastNonce: 0 })).toThrow();
    expect(() =>
      journalSchema.parse({
        ...journal,
        intents: [{ ...journal.intents[0], signature: 'secret' }],
      }),
    ).toThrow();
    expect(() => executionScopeKey({ ...scope, network: 'mainnet' } as never)).toThrow();
    expect(executionScopeKey({ ...scope, signer: '0x' + '2'.repeat(40) })).not.toBe(
      executionScopeKey(scope),
    );
  });
});

it('an unresolved opening does not block a fresh reduce-only risk action, but unresolved reductions do', () => {
  const opening = prepareIntent(newJournal(scope), seed, now, new Uint8Array(32));
  const reduction = { ...seed, draft: { ...seed.draft, side: 'sell' as const, reduceOnly: true } };
  const j = { ...opening.journal, intents: [markDispatchStarted(opening.intent, now)] };
  const reduced = prepareIntent(j, reduction, now + 1, new Uint8Array(32).fill(1));
  expect(reduced.intent.seed.draft.reduceOnly).toBe(true);
  expect(() =>
    prepareIntent(reduced.journal, reduction, now + 2, new Uint8Array(32).fill(2)),
  ).toThrow('UNRESOLVED_INTENT');
});
