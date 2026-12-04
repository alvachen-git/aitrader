import { expect, it } from 'vitest';
import {
  beginDraftValidation,
  createDraftState,
  editDraft,
  finishDraftValidation,
  parsePreviewContext,
  syncDraftState,
  type DraftInput,
  type PreviewContext,
} from '../../packages/execution-domain/src';
import fixture from '../fixtures/synthetic/execution/draft-context.json';
const now = fixture.now;
const ctx = () => parsePreviewContext(structuredClone(fixture.context));
function edited() {
  return editDraft(createDraftState(ctx(), now), fixture.draft as DraftInput);
}
function previewed() {
  const state = beginDraftValidation(edited(), ctx(), now);
  return finishDraftValidation(state, state.job!, ctx(), now);
}

it('has explicit draft → validating → preview/invalid transitions', () => {
  const draft = edited();
  expect(draft.phase).toBe('draft');
  const waiting = beginDraftValidation(draft, ctx(), now);
  expect(waiting.phase).toBe('validating');
  expect(finishDraftValidation(waiting, waiting.job!, ctx(), now).phase).toBe('preview');
  const bad = beginDraftValidation(editDraft(draft, { quantity: '1e2' }), ctx(), now);
  expect(finishDraftValidation(bad, bad.job!, ctx(), now).phase).toBe('invalid');
});
it.each([
  { price: '60001' },
  { quantity: '0.002' },
  { side: 'sell' as const },
  { reduceOnly: true },
])('an edit revokes the previous preview %#', (patch) => {
  const state = editDraft(previewed(), patch);
  expect(state.phase).toBe('draft');
  expect(state.result).toBeNull();
});
it.each([
  'revision',
  'asset',
  'rules',
  'book',
  'generation',
  'accountRevision',
  'position',
  'accountMode',
  'margin',
  'leverage',
  'openingStatus',
  'collateral',
])('context change %s irreversibly invalidates an old preview', (kind) => {
  const original = previewed();
  const next: PreviewContext = structuredClone(ctx());
  if (kind === 'revision') next.market.reference.revision = 'b'.repeat(64);
  if (kind === 'asset') next.market.reference.assetId++;
  if (kind === 'rules') next.market.szDecimals = 3;
  if (kind === 'book') next.book!.bid = '60001';
  if (kind === 'generation') next.generation++;
  if (kind === 'accountRevision') next.account!.revision = 'new';
  if (kind === 'position') next.account!.positionSize = '0.2';
  if (kind === 'accountMode') next.account!.mode = 'unified';
  if (kind === 'margin') next.account!.marginType = 'isolated';
  if (kind === 'leverage') next.account!.leverage = 5;
  if (kind === 'openingStatus') next.openingStatus = 'halted';
  if (kind === 'collateral') next.market.collateral = 'new-token';
  const result = syncDraftState(original, next, now + 1);
  expect(result.phase).toBe('invalidated');
  expect(result.result).toBeNull();
  expect(syncDraftState(result, ctx(), now + 2).phase).toBe('invalidated');
  expect(result.input).toEqual(original.input);
});
it.each(['wallet', 'account', 'disconnect', 'market', 'dex'])(
  'identity change %s clears draft as well as preview',
  (kind) => {
    const next: PreviewContext = structuredClone(ctx());
    if (kind === 'wallet') next.scope.walletId = 'wallet-two';
    if (kind === 'account') next.scope.account = '0x0000000000000000000000000000000000000002';
    if (kind === 'disconnect') next.scope = { network: 'testnet', walletId: null, account: null };
    if (kind === 'market') next.market.reference.key.coin = 'ETH';
    if (kind === 'dex')
      next.market.reference.key = { network: 'testnet', dex: 'xyz', coin: 'xyz:BTC' };
    const result = syncDraftState(previewed(), next, now + 1);
    expect(result.phase).toBe('invalidated');
    expect(result.input.price).toBe('');
    expect(result.input.quantity).toBe('');
  },
);
it('invalidates at the earliest freshness deadline, and cannot revive after clock rollback', () => {
  const state = previewed(),
    deadline = state.result!.preview!.expiresAtMs;
  expect(syncDraftState(state, ctx(), deadline - 1).phase).toBe('preview');
  const expired = syncDraftState(state, ctx(), deadline);
  expect(expired.invalidation).toBe('PREVIEW_EXPIRED');
  const rollback = syncDraftState(expired, ctx(), now);
  expect(rollback.phase).toBe('invalidated');
  expect(rollback.result).toBeNull();
});
it('late, cloned, superseded and foreign validation jobs cannot restore stale data', () => {
  const waiting = beginDraftValidation(edited(), ctx(), now),
    job = waiting.job!;
  const changed = editDraft(waiting, { price: '60001' });
  expect(finishDraftValidation(changed, job, ctx(), now + 1).phase).toBe('draft');
  expect(finishDraftValidation(waiting, structuredClone(job), ctx(), now).phase).toBe('validating');
  const newer = beginDraftValidation(waiting, ctx(), now + 1);
  expect(finishDraftValidation(newer, job, ctx(), now + 2).phase).toBe('validating');
  const foreign = beginDraftValidation(edited(), ctx(), now);
  expect(finishDraftValidation(foreign, job, ctx(), now).phase).toBe('validating');
  const next = structuredClone(ctx());
  next.generation++;
  expect(finishDraftValidation(waiting, job, next, now + 1).phase).toBe('invalidated');
  expect(finishDraftValidation(waiting, job, ctx(), now + 30_000).invalidation).toBe(
    'VALIDATION_EXPIRED',
  );
});
it('a new explicit validation is required after refreshed data; caller mutation does not alter jobs', () => {
  const input = structuredClone(ctx()),
    state = beginDraftValidation(edited(), input, now);
  input.book!.bid = '1';
  expect(state.job!.context.book!.bid).toBe('60000');
  const invalid = syncDraftState(previewed(), input, now + 1);
  const checking = beginDraftValidation(invalid, input, now + 2);
  expect(finishDraftValidation(checking, checking.job!, input, now + 2).phase).toBe('preview');
  expect(Object.isFrozen(checking.job!.input)).toBe(true);
});
it('revokes previews on invalid cross-network context and refuses invalid clocks before validation', () => {
  const state = previewed(),
    bad = structuredClone(ctx());
  Object.assign(bad.scope, { network: 'mainnet' });
  const invalidated = syncDraftState(state, bad, now);
  expect(invalidated.invalidation).toBe('INVALID_CONTEXT');
  expect(invalidated.result).toBeNull();
  expect(beginDraftValidation(state, bad, now).job).toBeNull();
  for (const at of [-1, Number.NaN, now - 1])
    expect(beginDraftValidation(state, ctx(), at).job).toBeNull();
});
