/** Observation facts only. A response header is not a completed request. */
export type ReadFact = {
  id: number;
  page: number;
  document: number;
  type: string;
  startedAt: number;
  responseAt: number | null;
  status: number | null;
  endedAt: number | null;
  outcome: 'pending' | 'completed' | 'http-error' | 'failed' | 'cancelled' | 'pending-at-stop';
  failure: string | null;
  context: string;
  endedContext: string | null;
};
export class ReadLedger {
  readonly rows: ReadFact[] = [];
  start(page: number, type: string, at: number, context: string, document = 0) {
    const row: ReadFact = {
      id: this.rows.length + 1,
      page,
      document,
      type,
      startedAt: at,
      responseAt: null,
      status: null,
      endedAt: null,
      outcome: 'pending',
      failure: null,
      context,
      endedContext: null,
    };
    this.rows.push(row);
    return row;
  }
  response(row: ReadFact, status: number, at: number) {
    row.status = status;
    row.responseAt = at;
  }
  finish(row: ReadFact, at: number, context = row.context) {
    row.endedAt = at;
    row.endedContext = context;
    row.outcome =
      row.status !== null && row.status >= 200 && row.status < 300 ? 'completed' : 'http-error';
  }
  fail(row: ReadFact, failure: string, at: number, context = row.context) {
    row.endedAt = at;
    row.endedContext = context;
    // ERR_ABORTED proves cancellation, not whether a symbol switch caused it.
    row.outcome = failure === 'net::ERR_ABORTED' ? 'cancelled' : 'failed';
    row.failure = /^net::ERR_[A-Z_]+$/.test(failure) ? failure : 'UNCLASSIFIED_NETWORK_FAILURE';
  }
  stop(at: number) {
    for (const row of this.rows)
      if (row.outcome === 'pending') {
        row.outcome = 'pending-at-stop';
        row.endedAt = at;
        row.endedContext = 'observer-stop';
      }
  }
  summary(at: number) {
    const outcomes: Record<string, number> = {};
    for (const row of this.rows) outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + 1;
    return {
      started: this.rows.length,
      outcomes,
      overdue: this.rows.filter((r) => r.outcome === 'pending' && at - r.startedAt > 15000).length,
      statuses: this.rows.reduce<Record<string, number>>((out, r) => {
        if (r.status !== null) out[r.status] = (out[r.status] ?? 0) + 1;
        return out;
      }, {}),
    };
  }
}

export function sampleCoverage(times: number[], start: number, end: number) {
  const ordered = times.filter((t) => t >= start && t <= end).sort((a, b) => a - b);
  const points = [start, ...ordered, end];
  const maxGapMs = points.slice(1).reduce((max, t, i) => Math.max(max, t - points[i]!), 0);
  return {
    samples: ordered.length,
    maxGapMs,
    pass: ordered.length >= 2 && end > start && maxGapMs <= 5000,
  };
}

export function unexpectedRead(row: ReadFact) {
  // Only an explicit browser offline error inside the injected offline window is expected.
  // A real 429/5xx, timeout or connection reset is never hidden by a fault label.
  return (
    row.outcome === 'http-error' ||
    (row.outcome === 'failed' &&
      !(row.endedContext === 'fault:offline' && row.failure === 'net::ERR_INTERNET_DISCONNECTED'))
  );
}

export type PhaseFact = { at: number; phase: string; reason: string; visible: boolean };
export type MarketWindow = {
  page: number;
  coin: string;
  startedAt: number;
  endedAt: number | null;
  phases: PhaseFact[];
};
export function windowQuality(window: MarketWindow, now: number) {
  const end = window.endedAt ?? now;
  const facts = [...window.phases]
    .filter((p) => p.at >= window.startedAt && p.at <= end)
    .sort((a, b) => a.at - b.at);
  const firstLive = facts.find((p) => p.phase === 'live' && p.visible)?.at ?? null;
  const warmupEnd = Math.min(firstLive ?? Infinity, window.startedAt + 15000, end);
  let eligibleMs = 0,
    liveMs = 0,
    longestGapMs = 0,
    gap = 0,
    gapCount = 0,
    hiddenMs = 0;
  for (let i = 0; i < facts.length; i++) {
    const fact = facts[i]!;
    const length = Math.max(0, (facts[i + 1]?.at ?? end) - Math.max(fact.at, warmupEnd));
    if (!fact.visible) {
      hiddenMs += length;
      gap = 0;
      continue;
    }
    eligibleMs += length;
    if (fact.phase === 'live') {
      liveMs += length;
      gap = 0;
    } else if (length) {
      if (!gap) gapCount++;
      gap += length;
      longestGapMs = Math.max(longestGapMs, gap);
    }
  }
  return {
    page: window.page,
    coin: window.coin,
    durationMs: end - window.startedAt,
    initialLiveMs: firstLive === null ? null : firstLive - window.startedAt,
    eligibleMs,
    hiddenMs,
    liveMs,
    liveRatio: eligibleMs ? liveMs / eligibleMs : null,
    longestGapMs,
    gapCount,
    pass:
      firstLive !== null &&
      firstLive - window.startedAt <= 15000 &&
      eligibleMs > 0 &&
      liveMs / eligibleMs >= 0.995 &&
      longestGapMs <= 10000,
  };
}
export function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? null;
}
export function memoryQuality(values: number[]) {
  const first = values[0] ?? null,
    last = values.at(-1) ?? null;
  const allowance = first === null ? null : Math.max(first * 0.3, 32 * 1024 * 1024);
  return {
    first,
    last,
    allowance,
    checkpoints: values.length,
    pass: values.length >= 2 && first !== null && last !== null && last - first <= allowance!,
  };
}
