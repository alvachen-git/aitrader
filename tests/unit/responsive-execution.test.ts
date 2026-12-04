import { expect, it, vi, afterEach } from 'vitest';
import { ReadBatch, operationProgress } from '../../packages/execution-client/src/read-batch';
import {
  visibleOrders,
  reconcileFeedback,
  type FeedbackOperation,
} from '../../packages/trading-ui/src/terminal/operation-feedback';
import { TradeSound } from '../../packages/trading-ui/src/terminal/sound';
import {
  newJournal,
  prepareIntent,
  markDispatchStarted,
} from '../../packages/execution-domain/src';
import { scope, seed } from '../helpers/execution';

afterEach(() => {
  vi.unstubAllGlobals();
});
it('bounds fresh reads to eight, drains failed reads and never starts queued work after abort', async () => {
  const controller = new AbortController(),
    batch = new ReadBatch(controller.signal);
  let active = 0,
    peak = 0,
    started = 0;
  const releases: (() => void)[] = [];
  const calls = Array.from({ length: 15 }, (_, index) =>
    batch.run(async () => {
      started++;
      peak = Math.max(peak, ++active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active--;
      if (index === 0) throw new Error('read failed');
      return index;
    }),
  );
  const results = Promise.allSettled(calls);
  expect(started).toBe(8);
  controller.abort();
  releases.forEach((release) => release());
  const settled = await results;
  expect(settled.filter((r) => r.status === 'rejected')).toHaveLength(8);
  expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(7);
  expect(peak).toBe(8);
  expect(started).toBe(8);
});
it('an observer exception cannot affect dispatch', () => {
  expect(() =>
    operationProgress(() => {
      throw new Error('render failed');
    }, 'receipt'),
  ).not.toThrow();
});
const op: FeedbackOperation = {
  id: 'ui-1',
  kind: 'submit',
  coin: 'BTC',
  draft: { side: 'buy', price: '59000', quantity: '0.0002', reduceOnly: false },
  phase: 'sending',
  started: 1,
  updated: 1,
};
const order = {
  coin: 'BTC',
  oid: 7,
  side: 'B' as const,
  limitPx: '59000',
  sz: '0.0001',
  origSz: '0.0002',
};
it('pending is distinct, matching acknowledgments deduplicate and cancel preserves partial quantity', () => {
  expect(visibleOrders('BTC', [], [op], [], 2)[0]).toMatchObject({
    oid: null,
    phase: 'sending',
    sz: '0.0002',
  });
  const acknowledged = { ...op, phase: 'open' as const, oid: 7 };
  expect(visibleOrders('BTC', [order], [acknowledged], [], 2)).toHaveLength(1);
  const cancel = {
    ...acknowledged,
    id: 'ui-2',
    kind: 'cancel' as const,
    phase: 'confirming' as const,
  };
  expect(visibleOrders('BTC', [order], [acknowledged, cancel], [], 2)[0]).toMatchObject({
    phase: 'confirming',
    sz: '0.0001',
  });
  const canceled = { ...cancel, phase: 'canceled' as const };
  expect(visibleOrders('BTC', [order], [acknowledged, canceled], [], 5000)).toEqual([]);
  expect(visibleOrders('xyz:NVDA', [order], [op], [], 2)).toEqual([]);
});
it('unknownOid remains confirming, terminal feedback never regresses on an older journal', () => {
  const intent = markDispatchStarted(
    prepareIntent(newJournal(scope), seed, Date.now(), new Uint8Array(32)).intent,
    Date.now(),
  );
  const journal = { ...newJournal(scope), intents: [intent] };
  const pending = { ...op, phase: 'confirming' as const, intentId: intent.clientIntentId };
  expect(reconcileFeedback(pending, [journal])).toBe(pending);
  const done = { ...pending, phase: 'filled' as const };
  expect(reconcileFeedback(done, [journal])).toBe(done);
});
it('an open snapshot arriving before the POST receipt merges by cloid and preserves partial size', () => {
  const cloid = '0x' + 'a'.repeat(32);
  const pending = { ...op, cloid };
  const rows = visibleOrders('BTC', [{ ...order, cloid }], [pending], [], 2);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ oid: 7, phase: 'partially_filled', sz: '0.0001' });
  const cancel = {
    ...op,
    id: 'cancel',
    kind: 'cancel' as const,
    oid: 7,
    phase: 'confirming' as const,
  };
  expect(visibleOrders('BTC', [{ ...order, cloid }], [pending, cancel], [], 2)[0]?.phase).toBe(
    'confirming',
  );
  // A coincidentally identical draft without the identifier must never be guessed to match.
  expect(visibleOrders('BTC', [order], [pending], [], 2)).toHaveLength(2);
});
it('sound is gesture unlocked, deduplicated, silent when hidden/muted, and storage failure is harmless', async () => {
  const starts = vi.fn();
  const resume = vi.fn(async () => undefined);
  const ctx = {
    state: 'running',
    currentTime: 0,
    destination: {},
    resume,
    createOscillator: () => ({
      frequency: { value: 0 },
      connect: vi.fn(),
      start: starts,
      stop: vi.fn(),
      disconnect: vi.fn(),
    }),
    createGain: () => ({
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
  };
  vi.stubGlobal(
    'AudioContext',
    class {
      constructor() {
        return ctx;
      }
    },
  );
  const doc = { hidden: false };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {
      throw new Error('denied');
    },
  });
  const sound = new TradeSound();
  expect(sound.loadPreference()).toBe(true);
  sound.play('one', 'tap');
  sound.play('one', 'tap');
  await Promise.resolve();
  expect(starts).toHaveBeenCalledTimes(1);
  sound.play('one', 'success');
  sound.play('one', 'success');
  await Promise.resolve();
  expect(starts).toHaveBeenCalledTimes(3);
  doc.hidden = true;
  sound.play('two', 'success');
  doc.hidden = false;
  sound.play('two', 'success');
  await Promise.resolve();
  expect(starts).toHaveBeenCalledTimes(3);
  expect(sound.toggle()).toBe(false);
  sound.play('three', 'tap');
  await Promise.resolve();
  expect(starts).toHaveBeenCalledTimes(3);
});
