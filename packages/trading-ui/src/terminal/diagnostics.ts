import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import type { MarketSnapshot } from '@stockperp/execution-client';

function marketSample(market: MarketSnapshot) {
  const health = market.health;
  return {
    atMs: Date.now(),
    coin: market.coin,
    interval: market.interval,
    phase: market.phase,
    reason: health.reason,
    acknowledgements: health.acknowledgements,
    bookStale: market.bookStale,
    quoteStale: market.quoteStale,
    bookAgeMs: market.book ? Date.now() - market.book.time : null,
    bookWsAt: health.bookWsAt,
    quoteWsAt: health.quoteWsAt,
    lastMessageAt: health.lastMessageAt,
    bookSource: health.bookSource,
    reconnects: health.reconnects,
    bookRefreshes: health.bookRefreshes,
    quoteRefreshes: health.quoteRefreshes,
    refreshFailures: health.refreshFailures,
    lastDisconnect: health.lastDisconnect,
  };
}
const marketHealth: ReturnType<typeof marketSample>[] = [];
/** Bounded public-feed diagnostics: no prices, addresses, raw frames or account facts. */
export function recordMarketHealth(market: MarketSnapshot) {
  const previous = marketHealth.at(-1);
  if (
    previous &&
    previous.coin === market.coin &&
    previous.interval === market.interval &&
    previous.phase === market.phase &&
    previous.reason === market.health.reason &&
    Date.now() - previous.atMs < 10000
  )
    return;
  marketHealth.push(marketSample(market));
  if (marketHealth.length > 120) marketHealth.shift();
}

const names = new Set([
  'market.render',
  'order.push.visible',
  'review.visible',
  'submit.receipt',
  'receipt.visible',
  'submit.feedback',
  'cancel.feedback',
  'submit.queue',
  'cancel.queue',
  'submit.preflight',
  'cancel.preflight',
  'submit.signing',
  'cancel.signing',
  'submit.exchange',
  'cancel.exchange',
  'cancel.status',
  'background.sync',
]);
export function timingReport(samples: readonly { name: string; duration: number }[]) {
  const groups = new Map<string, number[]>();
  for (const sample of samples) {
    const name = sample.name.replace(/^stockperp\./, '');
    if (!names.has(name) || !Number.isFinite(sample.duration) || sample.duration < 0) continue;
    const values = groups.get(name) ?? [];
    if (values.length < 500) values.push(sample.duration);
    groups.set(name, values);
  }
  return Object.fromEntries(
    [...groups].map(([name, values]) => {
      values.sort((a, b) => a - b);
      const percentile = (p: number) =>
        Math.round(values[Math.max(0, Math.ceil(values.length * p) - 1)]! * 10) / 10;
      return [
        name,
        {
          count: values.length,
          p50Ms: percentile(0.5),
          p95Ms: percentile(0.95),
          p99Ms: percentile(0.99),
        },
      ];
    }),
  );
}
/** Explicit allowlist: no address, position, order contents, signature or raw request enters exports. */
export function diagnosticReport(samples: readonly { name: string; duration: number }[]) {
  return {
    schemaVersion: 1,
    release: 'mainnet-v1-candidate',
    network: EXECUTION_PROFILE.network,
    capability: EXECUTION_PROFILE.mode,
    generatedAt: new Date().toISOString(),
    measurements: 'local-browser-observations',
    timings: timingReport(samples),
    marketHealth: marketHealth.map((sample) => ({ ...sample })),
  };
}
export function downloadDiagnostics() {
  const report = diagnosticReport(performance.getEntriesByType('measure'));
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `stockperp-${EXECUTION_PROFILE.network}-diagnostics.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
