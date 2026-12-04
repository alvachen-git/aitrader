import { describe, expect, it } from 'vitest';
import { assessTerminalSamples, type TerminalSample } from '../../scripts/terminal-evidence';
const start = Date.UTC(2026, 10, 30, 6);
function samples(seconds = 3600): TerminalSample[] {
  return Array.from({ length: seconds / 5 + 1 }, (_, i) => ({
    kind: 'sample',
    atMs: start + i * 5000,
    elapsedMs: i * 5000,
    state: 'Live',
    coin: 'xyz:NVDA',
    weight: 106,
    requests: i,
    retries: 0,
    generation: 1,
    reconnects: 0,
    invalidFrames: 0,
    timers: 2,
    quoteSubscriptions: 6,
    accountSubscriptions: 0,
    bookAgeMs: 500,
    bookHealth: 'fresh',
    contextAgeMs: 100,
    depthVisible: true,
    heapBytes: 8 * 1024 * 1024,
    nodes: 800,
    listeners: 320,
    collected: i % 60 === 0,
    sockets: 1,
    subscriptionCount: 6,
  }));
}
describe('terminal soak evidence acceptance', () => {
  it('requires an actual full sample interval, including GC resource baselines', () => {
    expect(assessTerminalSamples(samples(), 3600).issues).toEqual([]);
    expect(assessTerminalSamples(samples(3595), 3600).issues).toContain('DURATION_SHORT');
    expect(
      assessTerminalSamples(
        samples().map((s) => ({ ...s, collected: false })),
        3600,
      ).issues,
    ).toContain('RESOURCE_SAMPLES_MISSING');
  });
  it('rejects interrupted capture, leaked sockets and out-of-scope accounts', () => {
    const interrupted = samples();
    interrupted.splice(20, 4);
    expect(assessTerminalSamples(interrupted, 3600).issues).toContain('OBSERVATION_GAP');
    expect(
      assessTerminalSamples(
        samples().map((s) => ({ ...s, sockets: 2 })),
        3600,
      ).issues,
    ).toContain('RESOURCE_SCOPE_EXCEEDED');
    expect(
      assessTerminalSamples(
        samples().map((s) => ({ ...s, accountSubscriptions: 6 })),
        3600,
      ).issues,
    ).toContain('RESOURCE_SCOPE_EXCEEDED');
  });
  it('distinguishes safe stale-source stop from a stale calculation', () => {
    const stale: TerminalSample[] = samples().map((s) => ({
      ...s,
      state: 'Syncing',
      bookHealth: 'stale',
      bookAgeMs: 6000,
      depthVisible: false,
    }));
    stale[0] = samples()[0]!;
    expect(assessTerminalSamples(stale, 3600).issues).toEqual([]);
    stale[1]!.depthVisible = true;
    expect(assessTerminalSamples(stale, 3600).issues).toContain('STALE_ESTIMATE');
  });
  it('flags retained heap, DOM and listener growth rather than transient allocations', () => {
    for (const field of ['heapBytes', 'nodes', 'listeners'] as const) {
      const growing = samples();
      for (const s of growing) if (s.elapsedMs >= 3000000) s[field] *= 10;
      expect(assessTerminalSamples(growing, 3600).issues).toContain('RESOURCE_GROWTH_REVIEW');
    }
    const temporary = samples();
    temporary[100]!.heapBytes *= 20;
    expect(assessTerminalSamples(temporary, 3600).issues).toEqual([]);
  });
  it('rejects budget violations, invalid frames and absence of live data', () => {
    expect(
      assessTerminalSamples(
        samples().map((s) => ({
          ...s,
          weight: 291,
          invalidFrames: 1,
          state: 'Connecting',
          depthVisible: false,
        })),
        3600,
      ).issues,
    ).toEqual(expect.arrayContaining(['BUDGET_EXCEEDED', 'INVALID_FRAMES', 'NO_LIVE_DATA']));
  });
});
