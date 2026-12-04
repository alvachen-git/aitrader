import { expect, it } from 'vitest';
import {
  ReadLedger,
  windowQuality,
  memoryQuality,
  sampleCoverage,
  unexpectedRead,
} from '../../scripts/market-observation-model';

it('fails incomplete observation coverage even when the last rendered status stayed LIVE during sleep', () => {
  expect(sampleCoverage([0, 1000, 2000, 63000, 64000], 0, 65000)).toMatchObject({
    maxGapMs: 61000,
    pass: false,
  });
  expect(sampleCoverage([1000, 2000, 3000], 0, 4000).pass).toBe(true);
  expect(sampleCoverage([1000, 2000], 0, 9000).pass).toBe(false);
});

it('attributes injected offline errors by failure time without hiding actual HTTP or network errors', () => {
  const ledger = new ReadLedger(),
    row = ledger.start(1, 'l2Book', 0, 'steady');
  ledger.fail(row, 'net::ERR_INTERNET_DISCONNECTED', 100, 'fault:offline');
  expect(unexpectedRead(row)).toBe(false);
  ledger.fail(row, 'net::ERR_CONNECTION_RESET', 100, 'fault:offline');
  expect(unexpectedRead(row)).toBe(true);
  ledger.response(row, 429, 100);
  ledger.finish(row, 110, 'fault:offline');
  expect(unexpectedRead(row)).toBe(true);
});

it('does not count HTTP 200 headers as a completed body and preserves later failure', () => {
  const ledger = new ReadLedger(),
    row = ledger.start(1, 'l2Book', 0, 'steady');
  ledger.response(row, 200, 50);
  expect(ledger.summary(16000)).toMatchObject({ outcomes: { pending: 1 }, overdue: 1 });
  ledger.fail(row, 'net::ERR_CONNECTION_RESET', 17000);
  expect(row).toMatchObject({ status: 200, outcome: 'failed' });
});
it('separates explicit cancellation, HTTP failure and shutdown leftovers without inferring their cause', () => {
  const ledger = new ReadLedger();
  const a = ledger.start(1, 'l2Book', 0, 'switch');
  ledger.fail(a, 'net::ERR_ABORTED', 20);
  const b = ledger.start(1, 'l2Book', 0, 'steady');
  ledger.response(b, 429, 10);
  ledger.finish(b, 20);
  ledger.start(2, 'l2Book', 10, 'steady');
  ledger.stop(30);
  expect(ledger.summary(30).outcomes).toEqual({
    cancelled: 1,
    'http-error': 1,
    'pending-at-stop': 1,
  });
  expect(a.failure).toBe('net::ERR_ABORTED');
});
it('time-weights even short degradation between samples and caps startup exclusion', () => {
  const good = {
    page: 1,
    coin: 'BTC',
    startedAt: 0,
    endedAt: 100000,
    phases: [
      { at: 0, phase: 'connecting', reason: 'baseline', visible: true },
      { at: 1000, phase: 'live', reason: 'live', visible: true },
      { at: 50000, phase: 'degraded', reason: 'book-stale', visible: true },
      { at: 50200, phase: 'live', reason: 'live', visible: true },
    ],
  };
  expect(windowQuality(good, 100000)).toMatchObject({
    pass: true,
    longestGapMs: 200,
    gapCount: 1,
    liveMs: 98800,
  });
  expect(
    windowQuality({ ...good, phases: [good.phases[0]!, { ...good.phases[1]!, at: 20000 }] }, 100000)
      .pass,
  ).toBe(false);
  expect(windowQuality({ ...good, phases: [good.phases[0]!] }, 100000).pass).toBe(false);
});
it('never credits hidden intervals as healthy visible market time', () => {
  const quality = windowQuality(
    {
      page: 1,
      coin: 'BTC',
      startedAt: 0,
      endedAt: 10000,
      phases: [
        { at: 0, phase: 'live', reason: 'live', visible: true },
        { at: 2000, phase: 'paused', reason: 'paused', visible: false },
        { at: 9000, phase: 'live', reason: 'live', visible: true },
      ],
    },
    10000,
  );
  expect(quality).toMatchObject({ hiddenMs: 7000, eligibleMs: 3000, liveRatio: 1 });
});
it('requires comparable memory checkpoints and rejects retained growth beyond the specified allowance', () => {
  const mib = 1024 * 1024;
  expect(memoryQuality([50 * mib]).pass).toBe(false);
  expect(memoryQuality([50 * mib, 80 * mib]).pass).toBe(true);
  expect(memoryQuality([50 * mib, 90 * mib]).pass).toBe(false);
});
