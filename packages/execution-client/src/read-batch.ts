/** One fresh operation, at most eight reads. No cross-account cache or write capability. */
export class ReadBatch {
  private active = 0;
  private waiting: (() => void)[] = [];
  private rateWaits = new Map<symbol, number>();
  constructor(
    readonly signal: AbortSignal,
    readonly limit = 8,
    private readonly notifyRateWait?: (retryAfterMs: number) => void,
  ) {}
  // Each request gets its own observer. One read resuming must not hide another read's wait.
  get onRateWait(): ((retryAfterMs: number) => void) | undefined {
    if (!this.notifyRateWait) return undefined;
    const id = Symbol();
    return (delay) => {
      const now = Date.now();
      if (delay > 0) this.rateWaits.set(id, now + delay);
      else this.rateWaits.delete(id);
      this.notifyRateWait?.(
        Math.max(0, ...[...this.rateWaits.values()].map((until) => until - now)),
      );
    };
  }
  async run<T>(read: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      this.signal.throwIfAborted();
      return await read();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}

export type OperationProgress = {
  stage: 'throttled' | 'queued' | 'checking' | 'prepared' | 'signing' | 'sending' | 'receipt';
  at: number;
  clientIntentId?: string;
  cloid?: string;
  oid?: number;
  queueId?: string;
  children?: { clientIntentId?: string; cloid?: string; oid?: number }[];
};
export type OperationObserver = (progress: OperationProgress) => void;
export function operationProgress(
  observer: OperationObserver | undefined,
  stage: OperationProgress['stage'],
  identity: Omit<Partial<OperationProgress>, 'stage' | 'at'> = {},
) {
  // Rendering/telemetry failures cannot change the execution result or cause a resend.
  try {
    observer?.({ ...identity, stage, at: performance.now() });
  } catch {
    /* observer only */
  }
}
