import { expect, it } from 'vitest';
import {
  markDispatchStarted,
  newJournal,
  prepareIntent,
  reconcileIntent,
  type RecoveryEvidence,
} from '../../packages/execution-domain/src';
import { scope, seed } from '../helpers/execution';
const now = 1800000000000;
const intent = markDispatchStarted(
  prepareIntent(newJournal(scope), seed, now, new Uint8Array(32)).intent,
  now,
);
const order = {
  coin: 'BTC',
  side: 'B',
  limitPx: '60000',
  sz: '1',
  origSz: '1',
  oid: 42,
  timestamp: now,
  cloid: intent.cloid,
  reduceOnly: false,
};
const fill = {
  coin: 'BTC',
  side: 'B',
  px: '60000',
  sz: '0.25',
  time: now + 1,
  startPosition: '0',
  dir: 'Open Long',
  closedPnl: '0',
  hash: 'synthetic-only',
  oid: 42,
  crossed: false,
  fee: '0.1',
  builderFee: '0.02',
  feeToken: 'USDC',
  tid: 1,
};
function evidence(status = 'unknownOid', sz = '1'): RecoveryEvidence {
  return {
    scope,
    clientIntentId: intent.clientIntentId,
    cloid: intent.cloid,
    observedAtMs: now + 10,
    status:
      status === 'unknownOid'
        ? { status }
        : { status: 'order', order: { order: { ...order, sz }, status, statusTimestamp: now + 1 } },
    openOrders: status === 'open' ? [{ ...order, sz }] : [],
    fills: [],
  };
}
it('unknownOid + absent opens/fills stays unresolved, never proves not sent', () => {
  expect(reconcileIntent(intent, evidence())).toMatchObject({
    phase: 'unknown',
    reason: 'UNKNOWN_OID_NOT_PROOF',
    filledSize: '0',
  });
});
it('finds placed order and preserves partial fills across replay/refresh', () => {
  const e = evidence('open', '0.75');
  e.fills = [fill, fill];
  const partial = reconcileIntent(intent, e);
  expect(partial).toMatchObject({ phase: 'partially_filled', filledSize: '0.25', oid: 42 });
  expect(partial.fills).toHaveLength(1);
  const again = reconcileIntent(partial, { ...e, observedAtMs: now + 20 });
  expect(again.fills).toHaveLength(1);
  expect(again.filledSize).toBe('0.25');
  expect(again.fills[0]?.fee).toBe('0.1');
});
it('keeps partial quantity when canceled and never infers fills from a canceled zero size', () => {
  const partial = reconcileIntent(intent, { ...evidence('open', '0.75'), fills: [fill] });
  const canceled = reconcileIntent(partial, {
    ...evidence('canceled', '0'),
    observedAtMs: now + 20,
  });
  expect(canceled).toMatchObject({ phase: 'canceled', filledSize: '0.25' });
});
it('filled status is authoritative; complete correlated fills can recover unknown status', () => {
  expect(reconcileIntent(intent, evidence('filled', '0'))).toMatchObject({
    phase: 'filled',
    filledSize: '1',
  });
  const known = { ...intent, oid: 42 };
  expect(reconcileIntent(known, { ...evidence(), fills: [{ ...fill, sz: '1' }] })).toMatchObject({
    phase: 'filled',
    filledSize: '1',
  });
});
it('fills without an oid/cloid link do not get assigned based on price or coin', () => {
  expect(reconcileIntent(intent, { ...evidence(), fills: [{ ...fill, sz: '1' }] }).filledSize).toBe(
    '0',
  );
});
it.each(['futureStatus', 'triggered'])(
  'unrecognized or unsupported lifecycle remains unknown: %s',
  (wire) => expect(reconcileIntent(intent, evidence(wire))).toMatchObject({ phase: 'unknown' }),
);
it.each(['canceled', 'marginCanceled', 'reduceOnlyCanceled', 'scheduledCancel'])(
  'recognizes cancellation %s',
  (wire) => expect(reconcileIntent(intent, evidence(wire))).toMatchObject({ phase: 'canceled' }),
);
it.each(['rejected', 'tickRejected', 'perpMarginRejected'])('recognizes rejection %s', (wire) =>
  expect(reconcileIntent(intent, evidence(wire))).toMatchObject({ phase: 'rejected' }),
);
it('cross-source conflict is unresolved; cumulative fill facts never roll back', () => {
  const partial = reconcileIntent(intent, { ...evidence('open', '0.75'), fills: [fill] });
  const e = evidence('canceled', '0.75');
  e.openOrders = [{ ...order, sz: '0.75' }];
  expect(reconcileIntent(partial, { ...e, observedAtMs: now + 20 })).toMatchObject({
    phase: 'unknown',
    filledSize: '0.25',
  });
  expect(
    reconcileIntent(partial, { ...evidence('open', '1'), observedAtMs: now + 20 }).filledSize,
  ).toBe('0.25');
});
it.each(['coin', 'side', 'cloid', 'origSz', 'limitPx', 'reduceOnly'])(
  'refuses mismatched %s',
  (field) => {
    const e = evidence('open');
    const v = e.status as { order: { order: Record<string, unknown> } };
    v.order.order[field] = {
      coin: 'xyz:BTC',
      side: 'A',
      cloid: '0x' + 'b'.repeat(32),
      origSz: '2',
      limitPx: '50000',
      reduceOnly: true,
    }[field];
    expect(reconcileIntent(intent, e)).toMatchObject({
      phase: 'unknown',
      reason: 'ORDER_IDENTITY_MISMATCH',
    });
  },
);
it('rejects mismatched scope, malformed responses, excessive fills and conflicting dedup keys', () => {
  expect(
    reconcileIntent(intent, { ...evidence(), scope: { ...scope, network: 'mainnet' } as never })
      .phase,
  ).toBe('unknown');
  expect(reconcileIntent(intent, { ...evidence(), openOrders: {} }).reason).toBe(
    'INVALID_RECOVERY_RESPONSE',
  );
  expect(
    reconcileIntent(intent, { ...evidence('open', '0.75'), fills: [fill, { ...fill, sz: '0.3' }] })
      .reason,
  ).toBe('CONFLICTING_FILL_REPLAY');
  expect(
    reconcileIntent(intent, { ...evidence('open'), fills: [{ ...fill, sz: '2' }] }).reason,
  ).toBe('FILL_QUANTITY_CONFLICT');
});
it('terminal state cannot be silently reopened by stale data', () => {
  const terminal = reconcileIntent(intent, evidence('filled', '0'));
  expect(reconcileIntent(terminal, { ...evidence('open'), observedAtMs: now + 20 })).toMatchObject({
    phase: 'unknown',
    filledSize: '1',
  });
});
