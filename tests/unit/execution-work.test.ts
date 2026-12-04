import { expect, it } from 'vitest';
import {
  admitWork,
  assertBudget,
  claimWork,
  expireWork,
  releaseWork,
  reservedFunds,
  workSchema,
  type ExecutionWork,
} from '../../packages/execution-client/src/execution-work';
import {
  prepareIntent,
  newJournal,
  markDispatchStarted,
} from '../../packages/execution-domain/src';
import { scope, seed } from '../helpers/execution';
const now = 1_800_000_000_000;
function task(patch: Partial<ExecutionWork> = {}) {
  return workSchema.parse({
    id: crypto.randomUUID(),
    owner: crypto.randomUUID(),
    scope,
    kind: 'order',
    coin: 'BTC',
    pool: 'unified:USDC',
    amount: '12.000123',
    state: 'queued',
    createdAt: now,
    expiresAt: now + 15_000,
    ...patch,
  });
}
it('atomically accounts across markets/signers with exact decimals and rejects stale-budget reuse', () => {
  const a = task(),
    b = task({ coin: 'xyz:NVDA', scope: { ...scope, signer: '0x' + '2'.repeat(40) } });
  const rows = admitWork([], a, '24.000245', now, now);
  expect(() => admitWork(rows, b, '24.000245', now, now)).toThrow('FUNDS_RESERVED');
  expect(admitWork(rows, b, '24.000246', now, now)).toHaveLength(2);
  const released = releaseWork(a, now + 100);
  expect(reservedFunds([released], a.pool, now)).toBe(a.amount);
  expect(reservedFunds([released], a.pool, now + 101)).toBe('0');
  expect(() => assertBudget([], b, '1000', now - 15001, now)).toThrow('PREVIEW_EXPIRED');
  expect(() => admitWork(rows, task({ pool: 'standard::USDC' }), '1000', now, now)).toThrow(
    'PREVIEW_CHANGED',
  );
});
it('normal work cannot occupy the cancel lane; cancel then reduction outrank queued openings', () => {
  const a = task({ state: 'sending', activeUntil: now + 1000 }),
    b = task({ state: 'sending', activeUntil: now + 1000 });
  const open = task(),
    cancel = task({ kind: 'cancel', amount: '0', oid: 1 }),
    reduce = task({ kind: 'reduce', amount: '0' });
  expect(claimWork([a, b, open, cancel], open.id, now)).toBeNull();
  expect(claimWork([a, b, open, cancel], cancel.id, now)?.state).toBe('checking');
  expect(claimWork([open, reduce, cancel], open.id, now)).toBeNull();
  expect(claimWork([open, reduce], reduce.id, now)?.state).toBe('checking');
  expect(claimWork([open, reduce], open.id, now)).toBeNull();
});
it('queued expiry releases only provably unsent work; sending/unknown never expire their risk budget', () => {
  const rows = ['queued', 'checking', 'sending', 'unknown', 'settling'].map((state) =>
    task({ state: state as ExecutionWork['state'] }),
  );
  const expired = expireWork(rows, now + 20_000);
  expect(expired.map((w) => w.state)).toEqual([
    'released',
    'released',
    'unknown',
    'unknown',
    'settling',
  ]);
  expect(reservedFunds(expired, 'unified:USDC', now + 20_001)).toBe('36.000369');
  expect(() =>
    admitWork([task({ kind: 'reduce' })], task({ kind: 'reduce' }), '1000', now, now),
  ).toThrow('EXISTING_REDUCE_ORDER');
});
it('unknown-risk storage saturation still leaves the cancellation budget available', () => {
  const rows = Array.from({ length: 256 }, () => task({ state: 'unknown' }));
  expect(() => admitWork(rows, task(), '100000', now, now)).toThrow('RESERVATION_CAPACITY');
  const cancel = task({ kind: 'cancel', amount: '0', pool: 'cancel', oid: 7 });
  expect(admitWork(rows, cancel, '0', now, now)).toHaveLength(257);
});
for (const count of [100, 500])
  it(`${count} rapid admissions stay bounded, preserve risk and reserve cancel capacity`, () => {
    let rows: ExecutionWork[] = [];
    let rejected = 0;
    for (let i = 0; i < count; i++) {
      try {
        rows = admitWork(rows, task(), '1000', now, now);
      } catch (e) {
        expect((e as Error).message).toBe('EXECUTION_QUEUE_FULL');
        rejected++;
      }
    }
    expect(rows).toHaveLength(20);
    expect(rejected).toBe(count - 20);
    expect(reservedFunds(rows, 'unified:USDC', now)).toBe('240.00246');
    for (let i = 0; i < 8; i++)
      rows = admitWork(
        rows,
        task({ kind: 'cancel', amount: '0', pool: 'cancel', oid: i }),
        '0',
        now,
        now,
      );
    expect(rows).toHaveLength(28);
    expect(() =>
      admitWork(rows, task({ kind: 'cancel', amount: '0', oid: 99 }), '0', now, now),
    ).toThrow('EXECUTION_QUEUE_FULL');
  });
it('legacy unknowns remain blocked; only explicitly reserved IDs can coexist with the next durable intent', () => {
  const first = prepareIntent(newJournal(scope), seed, now, new Uint8Array(32));
  const journal = { ...first.journal, intents: [markDispatchStarted(first.intent, now)] };
  expect(() => prepareIntent(journal, seed, now + 1, new Uint8Array(32).fill(1))).toThrow(
    'UNRESOLVED_INTENT',
  );
  const next = prepareIntent(journal, seed, now + 1, new Uint8Array(32).fill(1), [
    first.intent.clientIntentId,
  ]);
  expect(next.intent.nonce).toBeGreaterThan(first.intent.nonce);
  expect(next.intent.cloid).not.toBe(first.intent.cloid);
});
