import { expect, it } from 'vitest';
import {
  type RateState,
  emptyRateState,
  takeWeight,
  takeAction,
  mergeQuota,
  penalize,
  infoWeight,
  responseWeight,
  retryAfterMs,
  limitedResponse,
} from '../../packages/execution-client/src/rate-budget';
import { intentNeedsRecovery } from '../../packages/execution-client/src/indexed-journal';
import {
  newJournal,
  prepareIntent,
  markDispatchStarted,
} from '../../packages/execution-domain/src';
import { scope, seed } from '../helpers/execution';

it('counts documented base/response weights and reserves a part of the IP budget for cancellation', () => {
  expect(infoWeight('orderStatus')).toBe(2);
  expect(infoWeight('extraAgents')).toBe(20);
  expect(infoWeight('userRole')).toBe(60);
  expect(responseWeight('historicalOrders', Array(2000))).toBe(100);
  expect(responseWeight('candleSnapshot', Array(61))).toBe(2);
  expect(responseWeight('meta', Array(2000))).toBe(0);
  let s = emptyRateState();
  s = takeWeight(s, 1, 'normal', 100_000).state;
  for (let n = 0; n < 10; n++) s = takeWeight(s, 20, 'background', 100_000).state;
  expect(takeWeight(s, 20, 'background', 100_001).wait).toBe(59_999);
  expect(takeWeight(s, 20, 'normal', 100_001).wait).toBe(0);
  s = takeWeight(s, 849, 'normal', 100_001).state;
  expect(takeWeight(s, 1, 'normal', 100_002).wait).toBeGreaterThan(0);
  expect(takeWeight(s, 150, 'cancel', 100_002).wait).toBe(0);
  expect(takeWeight(s, 20, 'normal', 160_001).wait).toBe(0);
});
it('public-only browsing keeps its normal allowance until trading traffic appears', () => {
  let s = emptyRateState();
  for (let n = 0; n < 9; n++) {
    const admitted = takeWeight(s, 100, 'background', 100_000);
    expect(admitted.wait).toBe(0);
    s = admitted.state;
  }
  expect(takeWeight(s, 1, 'background', 100_001).wait).toBeGreaterThan(0);
  s = takeWeight(s, 1, 'normal', 100_001).state;
  expect(takeWeight(s, 1, 'background', 100_002).wait).toBeGreaterThan(0);
  expect(takeWeight(s, 149, 'normal', 100_002).wait).toBe(0);
  expect(takeWeight(s, 299, 'cancel', 100_002).wait).toBe(0);
});
it('account quota and burst slots include independent cancel headroom and slow mode', () => {
  let s: RateState = mergeQuota(
    emptyRateState(),
    { nRequestsUsed: 0, nRequestsCap: 10, nRequestsSurplus: 0 },
    100_000,
  );
  for (let n = 0; n < 6; n++) {
    const r = takeAction(s, false, 100_000);
    expect(r.wait).toBe(0);
    s = r.state;
  }
  expect(takeAction(s, false, 100_000).wait).toBe(1000);
  for (let n = 0; n < 2; n++) {
    const r = takeAction(s, true, 100_000);
    expect(r.wait).toBe(0);
    s = r.state;
  }
  expect(takeAction(s, true, 100_000).wait).toBe(1000);
  s = { ...s, used: 10, buckets: [], lastSlow: 100_000 };
  expect(takeAction(s, false, 100_001).wait).toBe(9999);
  expect(takeAction(s, true, 100_001).wait).toBe(0);
  expect(takeAction({ ...s, used: 20 }, true, 100_001).wait).toBe(9999);
});
it('background cannot spend foreground headroom, but foreground usage does not starve remaining background allowance', () => {
  let s = emptyRateState();
  s = takeWeight(s, 100, 'background', 100_000).state;
  s = takeWeight(s, 500, 'normal', 100_001).state;
  expect(takeWeight(s, 80, 'background', 100_002).wait).toBe(0);
  s = takeWeight(s, 100, 'background', 100_002).state;
  expect(takeWeight(s, 1, 'background', 100_003).wait).toBeGreaterThan(0);
  expect(takeWeight(s, 350, 'normal', 100_003).wait).toBe(0);
  expect(
    s.buckets.filter((b) => b.priority === 'background').reduce((n, b) => n + b.weight, 0),
  ).toBe(200);
});
it('unavailable quotas are conservative and stale observations cannot restore spent capacity', () => {
  const first = takeAction(emptyRateState(), false, 100_000);
  expect(takeAction(first.state, false, 100_001).wait).toBe(9999);
  const next = mergeQuota(
    { ...first.state, used: 20 },
    { nRequestsUsed: 10, nRequestsCap: 100, nRequestsSurplus: 5 },
    100_001,
  );
  expect(next.used).toBe(20);
  expect(next.cap).toBe(100);
  expect(() => mergeQuota(next, {}, 100_002)).toThrow();
});
it('429 backoff is exponential, honors Retry-After, decays, and never shortens an existing cooldown', () => {
  const a = penalize(emptyRateState(), 100_000),
    b = penalize(a, 100_001);
  expect(a.blockedUntil).toBe(102_000);
  expect(b.blockedUntil).toBe(104_001);
  expect(penalize(b, 100_002, 120_000).blockedUntil).toBe(220_002);
  expect(penalize(b, 200_000).strikes).toBe(1);
  expect(retryAfterMs('30')).toBe(30_000);
  expect(retryAfterMs('nonsense')).toBe(0);
  expect(retryAfterMs(new Date(130_000).toUTCString(), 100_000)).toBe(30_000);
  expect(limitedResponse({ status: 'err', response: 'Too many requests' })).toBe(true);
  expect(
    limitedResponse({
      status: 'ok',
      response: { data: { statuses: [{ error: 'Rate limit exceeded' }] } },
    }),
  ).toBe(true);
  expect(limitedResponse({ status: 'ok', response: { memo: 'rate limited' } })).toBe(false);
});
it('never archives unknown/partial orders or a filled order awaiting its fill/fee facts', () => {
  const i = markDispatchStarted(
    prepareIntent(newJournal(scope), seed, 1000, new Uint8Array(32)).intent,
    1001,
  );
  expect(intentNeedsRecovery(i)).toBe(true);
  expect(intentNeedsRecovery({ ...i, phase: 'partially_filled' })).toBe(true);
  expect(intentNeedsRecovery({ ...i, phase: 'filled', filledSize: seed.draft.quantity })).toBe(
    true,
  );
  expect(intentNeedsRecovery({ ...i, phase: 'canceled', filledSize: '0' })).toBe(false);
  expect(intentNeedsRecovery({ ...i, phase: 'rejected' })).toBe(false);
});

it('one hour of simulated bursts/429s stays bounded and resumes after cooldown without replay', () => {
  let ip = emptyRateState(),
    action: RateState = mergeQuota(
      emptyRateState(),
      { nRequestsUsed: 0, nRequestsCap: 10000, nRequestsSurplus: 0 },
      100_000,
    );
  let allowed = 0,
    deferred = 0;
  for (let sec = 0; sec < 3600; sec++) {
    const now = 100_000 + sec * 1000;
    if (sec % 300 === 299) ip = penalize(ip, now, 10_000);
    for (let n = 0; n < 12; n++) {
      const cancel = n >= 10,
        a = takeAction(action, cancel, now),
        b = takeWeight(ip, 2, cancel ? 'cancel' : 'normal', now);
      if (a.wait || b.wait) deferred++;
      else {
        action = a.state;
        ip = b.state;
        allowed++;
      }
    }
    expect(action.buckets.length).toBeLessThanOrEqual(8);
    expect(ip.buckets.reduce((n, b) => n + b.weight, 0)).toBeLessThanOrEqual(1200);
  }
  expect(allowed).toBeGreaterThan(10000);
  expect(deferred).toBeGreaterThan(0);
  expect(takeWeight(ip, 2, 'cancel', 4_000_000).wait).toBe(0);
});
