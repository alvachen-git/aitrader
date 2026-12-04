export type TimingName =
  | 'market.render'
  | 'order.push.visible'
  | 'review.visible'
  | 'submit.receipt'
  | 'receipt.visible'
  | 'submit.feedback'
  | 'cancel.feedback'
  | 'submit.queue'
  | 'cancel.queue'
  | 'submit.preflight'
  | 'cancel.preflight'
  | 'submit.signing'
  | 'cancel.signing'
  | 'submit.exchange'
  | 'cancel.exchange'
  | 'cancel.status'
  | 'background.sync';
/** Local, bounded timing samples only: no account, order contents or network telemetry. */
export function recordTiming(name: TimingName, start: number) {
  if (typeof performance === 'undefined' || !Number.isFinite(start)) return;
  const key = 'stockperp.' + name;
  if (performance.getEntriesByName(key).length >= 500) performance.clearMeasures(key);
  performance.measure(key, { start: Math.max(0, start), end: performance.now() });
}
export function afterPaint(name: TimingName, start: number) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (!document.hidden) recordTiming(name, start);
    }),
  );
}
/** Give the immediate UI a paint before preflight/parsing, including on a busy main thread. */
export function yieldFeedback() {
  return new Promise<void>((resolve) => {
    if (document.hidden) setTimeout(resolve, 0);
    else requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}
