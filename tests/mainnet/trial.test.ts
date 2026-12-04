import { expect, it, vi } from 'vitest';
vi.mock(
  '../../packages/execution-profile/src/mainnet-release',
  async () => await import('../helpers/trial-release'),
);
import {
  EXECUTION_PROFILE,
  assertBatchOpeningLimits,
  assertOpeningAccess,
  assertTrialWindow,
  assertTrialNotional,
} from '../../packages/execution-domain/src';
import {
  workSchema,
  admitWork,
  claimWork,
  expireWork,
  releaseWork,
} from '../../packages/execution-client/src/execution-work';
import {
  assertOwnedTrialOrders,
  trialActionRows,
} from '../../packages/execution-client/src/trial-guard';

const window = EXECUTION_PROFILE.trial!;
const account = EXECUTION_PROFILE.accounts[0]!;
const now = Date.now();
const task = () =>
  workSchema.parse({
    id: crypto.randomUUID(),
    owner: crypto.randomUUID(),
    scope: { network: 'mainnet', account, signer: account },
    kind: 'order',
    coin: 'BTC',
    pool: 'unified:USDC',
    amount: '16',
    state: 'queued',
    createdAt: now,
    expiresAt: now + 30_000,
    trial: { run: window.id, notional: '15' },
  });
it('uses exact inclusive notionals and a half-open window, rejecting reduce and batch opens', () => {
  for (const v of ['10', '15', '10.000001', '14.999999'])
    expect(() => assertTrialNotional(v)).not.toThrow();
  for (const v of ['9.9999999', '15.0000001'])
    expect(() => assertTrialNotional(v)).toThrow('TRIAL_NOTIONAL');
  expect(() => assertTrialWindow(window.startsAt - 1)).toThrow('TRIAL_WINDOW');
  expect(() => assertTrialWindow(window.startsAt)).not.toThrow();
  expect(() => assertTrialWindow(window.endsAt)).toThrow('TRIAL_WINDOW');
  expect(() => assertOpeningAccess('BTC', true)).toThrow();
  expect(() => assertOpeningAccess('xyz:NVDA', false)).toThrow();
  expect(() => assertBatchOpeningLimits([])).toThrow('TRIAL_SINGLE_ONLY');
});
it('retains active slots after cash handoff, blocks duplicate admission, and expires unsent work', () => {
  const one = { ...task(), intentId: crypto.randomUUID(), oid: 9 };
  const two = task();
  const rows = admitWork([releaseWork(one)], two, '1000', now, now);
  expect(() => admitWork(rows, task(), '1000', now, now)).toThrow('TRIAL_CAPACITY');
  expect(() => admitWork(rows, two, '1000', now, now)).toThrow('DUPLICATE_OPERATION');
  expect(() => claimWork([two], two.id, two.expiresAt)).toThrow('QUEUE_EXPIRED');
  expect(expireWork([two], two.expiresAt)[0]?.trial?.closed).toBe(true);
  expect(() => assertOwnedTrialOrders(rows, account, [9, 12])).toThrow('TRIAL_FOREIGN_ORDER');
  expect(() => assertOwnedTrialOrders(rows, account, [9])).not.toThrow();
  expect(() => assertOwnedTrialOrders([{ ...one, trial: undefined }], account, [9])).toThrow();
});
it('binds signature and send to the order fields, nonce, build deadline and one durable send', () => {
  const base = task();
  const cloid = '0x' + 'a'.repeat(32);
  const work = {
    ...base,
    state: 'checking' as const,
    activeUntil: now + 30_000,
    trial: {
      ...base.trial!,
      nonce: now,
      asset: 0,
      cloid,
      buy: true,
      price: '50000',
      size: '0.0003',
    },
  };
  const order = {
    a: 0,
    b: true,
    p: '50000',
    s: '0.0003',
    r: false,
    t: { limit: { tif: 'Gtc' } },
    c: cloid,
  };
  const action = { type: 'order', grouping: 'na', orders: [order] };
  const check = (rows = [work], input = action, expiry = now + 15_000) =>
    trialActionRows(rows, account, input, now, expiry, false);
  expect(check()).toHaveLength(1);
  for (const patch of [
    { a: 1 },
    { b: false },
    { p: '50100' },
    { s: '0.0002' },
    { r: true },
    { c: '0x' + 'b'.repeat(32) },
  ])
    expect(() => check([work], { ...action, orders: [{ ...order, ...patch }] })).toThrow();
  expect(() => check([work], action, window.endsAt + 1)).toThrow();
  expect(() => check([{ ...work, trial: { ...work.trial, sent: true } }])).toThrow();
  expect(() => trialActionRows([work], account, action, now, now + 10_000, true)).toThrow();
  expect(() =>
    trialActionRows([{ ...work, state: 'sending' }], account, action, now, now + 10_000, true),
  ).not.toThrow();
  expect(() =>
    check([
      work,
      { ...work, id: crypto.randomUUID(), trial: { ...work.trial, nonce: now - 1, paused: true } },
    ]),
  ).toThrow('TRIAL_PAUSED');
});
it('permits only owned cancels after the opening window expires', () => {
  vi.spyOn(Date, 'now').mockReturnValue(window.endsAt + 1);
  try {
    const nonce = Date.now();
    const owned = { ...task(), oid: 7 };
    const cancel = {
      ...task(),
      kind: 'cancel' as const,
      state: 'checking' as const,
      oid: 7,
      activeUntil: nonce + 30_000,
      expiresAt: nonce + 30_000,
      trial: { ...owned.trial!, nonce, asset: 0 },
    };
    const rows = [owned, cancel];
    expect(
      trialActionRows(
        rows,
        account,
        { type: 'cancel', cancels: [{ a: 0, o: 7 }] },
        nonce,
        nonce + 5000,
        false,
      ),
    ).toEqual([cancel]);
    expect(() =>
      trialActionRows(
        rows,
        account,
        {
          type: 'cancel',
          cancels: [
            { a: 0, o: 7 },
            { a: 0, o: 8 },
          ],
        },
        nonce,
        nonce + 5000,
        false,
      ),
    ).toThrow();
    expect(() =>
      admitWork([], { ...task(), expiresAt: nonce + 10_000 }, '1000', nonce, nonce),
    ).toThrow('TRIAL_WINDOW');
  } finally {
    vi.restoreAllMocks();
  }
});
