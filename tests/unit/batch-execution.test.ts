import { expect, it } from 'vitest';
import {
  prepareIntentBatch,
  newJournal,
  journalSchema,
  executionActionSchema,
  markDispatchStarted,
  prepareIntent,
} from '../../packages/execution-domain/src';
import {
  admitBatch,
  admitWork,
  claimWork,
  reservedFunds,
  workSchema,
} from '../../packages/execution-client/src/execution-work';
import {
  emptyRateState,
  takeAction,
  takeWeight,
} from '../../packages/execution-client/src/rate-budget';
import { seed, scope } from '../helpers/execution';
const now = 1_800_000_000_000;
for (const count of [10, 50, 100])
  it(`${count} children share one nonce, unique cloids, independent reservations and one queue slot`, () => {
    const id = crypto.randomUUID(),
      owner = crypto.randomUUID();
    const prepared = prepareIntentBatch(
      newJournal(scope),
      Array.from({ length: count }, () => seed),
      now,
      Array.from({ length: count }, (_, n) => new Uint8Array(32).fill(n)),
      id,
    );
    expect(new Set(prepared.intents.map((i) => i.nonce)).size).toBe(1);
    expect(new Set(prepared.intents.map((i) => i.cloid)).size).toBe(count);
    expect(prepared.journal.lastNonce).toBe(now);
    const members = prepared.intents.map((i, index) =>
      workSchema.parse({
        id: crypto.randomUUID(),
        owner,
        scope,
        batch: { id, index, count },
        kind: 'order',
        coin: 'BTC',
        pool: 'unified:USDC',
        amount: '12.0001',
        createdAt: now,
        expiresAt: now + 15000,
        state: 'queued',
      }),
    );
    const rows = admitBatch([], members, '2000', now, now);
    expect(reservedFunds(rows, 'unified:USDC', now)).toBe(String(12.0001 * count));
    expect(reservedFunds(rows, 'unified:USDC', now, id)).toBe('0');
    const first = claimWork(rows, members[0]!.id, now)!;
    expect(first.state).toBe('checking');
    const active = rows.map((w) => ({ ...w, state: first.state, activeUntil: first.activeUntil }));
    const cancel = workSchema.parse({
      ...members[0],
      id: crypto.randomUUID(),
      batch: undefined,
      kind: 'cancel',
      oid: 3,
      amount: '0',
      pool: 'cancel',
    });
    expect(claimWork([...active, cancel], cancel.id, now)?.state).toBe('checking');
    expect(() => admitBatch([], members, '10', now, now)).toThrow('FUNDS_RESERVED');
    expect(() => admitBatch(rows, members, '5000', now, now)).toThrow('DUPLICATE_OPERATION');
    const next = prepareIntent(
      { ...prepared.journal, intents: prepared.intents.map((i) => markDispatchStarted(i, now)) },
      seed,
      now,
      new Uint8Array(32).fill(200),
      prepared.intents.map((i) => i.clientIntentId),
    );
    expect(next.intent.nonce).toBe(now + 1);
    const quota = takeAction({ ...emptyRateState(), cap: 10000 }, false, now, count);
    expect(quota.state.used).toBe(count);
    expect(quota.state.buckets).toHaveLength(1);
    expect(
      takeWeight(emptyRateState(), 1 + Math.floor(count / 40), 'normal', now).state.buckets[0]!
        .weight,
    ).toBe(count === 100 ? 3 : count === 50 ? 2 : 1);
  });
it('cannot reuse a nonce with another batch, index, kind or single action', () => {
  const p = prepareIntentBatch(
    newJournal(scope),
    [seed, seed],
    now,
    [new Uint8Array(32), new Uint8Array(32).fill(1)],
    crypto.randomUUID(),
  );
  const a = p.intents[0]!,
    b = p.intents[1]!;
  for (const patch of [
    { batch: undefined },
    { batch: { ...b.batch!, id: crypto.randomUUID() } },
    { batch: { ...b.batch!, index: 0 } },
    { batch: { ...b.batch!, count: 3 } },
  ])
    expect(
      journalSchema.safeParse({ ...p.journal, intents: [a, { ...b, ...patch }] }).success,
    ).toBe(false);
  expect(
    journalSchema.safeParse({
      ...p.journal,
      intents: [a],
      cancels: [
        {
          id: b.clientIntentId,
          reference: seed.reference,
          oid: 1,
          nonce: now,
          createdAtMs: now,
          phase: 'prepared',
          reason: 'LOCAL',
          batch: b.batch,
        },
      ],
    }).success,
  ).toBe(false);
});
it('validates every wire item and refuses duplicate identities and overlarge batches', () => {
  const row = {
    a: 0,
    b: true,
    p: '58000',
    s: '0.0002',
    r: false,
    t: { limit: { tif: 'Gtc' } },
    c: '0x' + '1'.repeat(32),
  };
  expect(
    executionActionSchema.safeParse({
      type: 'order',
      grouping: 'na',
      orders: [row, { ...row, c: '0x' + '2'.repeat(32) }],
    }).success,
  ).toBe(true);
  expect(
    executionActionSchema.safeParse({ type: 'order', grouping: 'na', orders: [row, row] }).success,
  ).toBe(false);
  expect(
    executionActionSchema.safeParse({
      type: 'cancel',
      cancels: [
        { a: 0, o: 1 },
        { a: 0, o: 1 },
      ],
    }).success,
  ).toBe(false);
  expect(() => takeAction({ ...emptyRateState(), cap: 50, used: 49 }, false, now, 2)).toThrow(
    'BATCH_QUOTA_UNAVAILABLE',
  );
  expect(() => takeAction(emptyRateState(), false, now, 100)).toThrow('BATCH_QUOTA_UNAVAILABLE');
  expect(takeAction({ ...emptyRateState(), cap: 50, used: 49 }, true, now, 50).state.used).toBe(99);
});
it('still refuses overlapping cancels inside a batch and additional risk beyond 256 unresolved children', () => {
  const id = crypto.randomUUID(),
    owner = crypto.randomUUID();
  const inputs = [0, 1].map((index) =>
    workSchema.parse({
      id: crypto.randomUUID(),
      owner,
      scope,
      batch: { id, index, count: 2 },
      kind: 'cancel',
      coin: 'BTC',
      pool: 'cancel',
      amount: '0',
      oid: 1,
      createdAt: now,
      expiresAt: now + 10000,
      state: 'queued',
    }),
  );
  expect(() => admitBatch([], inputs, '0', now, now)).toThrow('CANCEL_UNRESOLVED');
  const normal = {
    ...inputs[0]!,
    batch: undefined,
    kind: 'order' as const,
    pool: 'unified:USDC',
    amount: '10',
    state: 'unknown' as const,
  };
  const existing = Array.from({ length: 256 }, () => ({ ...normal, id: crypto.randomUUID() }));
  expect(() =>
    admitWork(
      existing,
      { ...normal, id: crypto.randomUUID(), state: 'queued' },
      '100000',
      now,
      now,
    ),
  ).toThrow('RESERVATION_CAPACITY');
});
