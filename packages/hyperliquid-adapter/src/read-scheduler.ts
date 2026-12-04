import { reconnectDelay } from './quotes/backoff';

type Job<Request, Response> = {
  key: string;
  request: Request;
  controller: AbortController;
  consumers: Set<object>;
  promise: Promise<Response>;
};
export type ReadSchedulerEvent<Request> = {
  type: 'request' | 'response' | 'retry' | 'failure';
  atMs: number;
  request: Request;
  weight: number;
  attempt: number;
  error?: string;
};

/** Page-local rolling budget, coalescing and bounded retries. Not a shared-NAT quota. */
export class WeightedReadScheduler<Request, Response> {
  readonly #jobs = new Map<string, Job<Request, Response>>();
  readonly #ledger: { at: number; weight: number }[] = [];
  #tail: Promise<void> = Promise.resolve();
  #disposed = false;
  #cooldownUntil = 0;
  #totalWeight = 0;
  #requestCount = 0;
  #retryCount = 0;
  #waitingUntilMs = 0;
  constructor(
    readonly reader: { request(input: Request, signal?: AbortSignal): Promise<Response> },
    readonly policy: {
      parse(input: Request): Request;
      reserve(input: Request): number;
      actual(input: Request, response: Response): number;
    },
    readonly options: {
      budgetPerMinute?: number;
      maxRetries?: number;
      random?: () => number;
      onEvent?: (event: ReadSchedulerEvent<Request>) => void;
    } = {},
  ) {
    if (
      !Number.isInteger(options.budgetPerMinute ?? 290) ||
      (options.budgetPerMinute ?? 290) < 20 ||
      (options.budgetPerMinute ?? 290) > 290
    )
      throw new RangeError('Page budget must be 20..290.');
    if (
      !Number.isInteger(options.maxRetries ?? 2) ||
      (options.maxRetries ?? 2) < 0 ||
      (options.maxRetries ?? 2) > 3
    )
      throw new RangeError('Retries must be 0..3.');
  }
  get metrics() {
    this.#prune();
    return {
      totalWeight: this.#totalWeight,
      rollingMinuteWeight: this.#ledger.reduce((sum, entry) => sum + entry.weight, 0),
      requests: this.#requestCount,
      retries: this.#retryCount,
      pending: this.#jobs.size,
      waitingUntilMs: this.#waitingUntilMs > Date.now() ? this.#waitingUntilMs : null,
    };
  }
  #prune() {
    while (this.#ledger[0] && this.#ledger[0].at <= Date.now() - 60_000) this.#ledger.shift();
  }
  async #wait(ms: number, signal: AbortSignal) {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => {
        cleanup();
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  request(input: Request, signal?: AbortSignal): Promise<Response> {
    const request = this.policy.parse(input);
    if (this.#disposed) return Promise.reject(new Error('SCHEDULER_DISPOSED'));
    if (signal?.aborted) return Promise.reject(signal.reason);
    const key = JSON.stringify(request);
    let job = this.#jobs.get(key);
    if (!job) {
      const controller = new AbortController();
      const promise = this.#tail.then(() => this.#run(created));
      const created: Job<Request, Response> = {
        key,
        request,
        controller,
        consumers: new Set(),
        promise: promise.finally(() => {
          if (this.#jobs.get(key) === created) this.#jobs.delete(key);
        }),
      };
      this.#tail = created.promise.then(
        () => {},
        () => {},
      );
      this.#jobs.set(key, created);
      job = created;
    }
    const current = job;
    const consumer = {};
    current.consumers.add(consumer);
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener('abort', abort);
        current.consumers.delete(consumer);
      };
      const abort = () => {
        cleanup();
        reject(signal?.reason);
        if (!current.consumers.size) {
          current.controller.abort();
          if (this.#jobs.get(key) === current) this.#jobs.delete(key);
        }
      };
      signal?.addEventListener('abort', abort, { once: true });
      current.promise.then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (error: unknown) => {
          cleanup();
          reject(error);
        },
      );
    });
  }
  async #run(job: Job<Request, Response>): Promise<Response> {
    const signal = job.controller.signal;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const weight = this.policy.reserve(job.request);
      if (weight > (this.options.budgetPerMinute ?? 290))
        throw new RangeError('REQUEST_EXCEEDS_PAGE_BUDGET');
      for (;;) {
        signal.throwIfAborted();
        this.#prune();
        const total = this.#ledger.reduce((sum, entry) => sum + entry.weight, 0);
        const budgetDelay =
          total + weight > (this.options.budgetPerMinute ?? 290)
            ? Math.max(1, this.#ledger[0]!.at + 60_001 - Date.now())
            : 0;
        const delay = Math.max(budgetDelay, this.#cooldownUntil - Date.now());
        if (delay <= 0) break;
        this.#waitingUntilMs = Date.now() + delay;
        try {
          await this.#wait(delay, signal);
        } finally {
          this.#waitingUntilMs = 0;
        }
      }
      const charge = { at: Date.now(), weight };
      this.#ledger.push(charge);
      this.#totalWeight += weight;
      this.#requestCount++;
      this.options.onEvent?.({
        type: 'request',
        atMs: Date.now(),
        request: job.request,
        weight,
        attempt,
      });
      try {
        const response = await this.reader.request(job.request, signal);
        const actual = this.policy.actual(job.request, response);
        this.#totalWeight += actual - charge.weight;
        charge.weight = actual;
        this.options.onEvent?.({
          type: 'response',
          atMs: Date.now(),
          request: job.request,
          weight: actual,
          attempt,
        });
        signal.throwIfAborted();
        return response;
      } catch (error) {
        const details = (error && typeof error === 'object' ? error : {}) as {
          status?: number;
          name?: string;
        };
        const retryable =
          details.status === 429 ||
          details.status === 503 ||
          details.name === 'TimeoutError' ||
          details.name === 'TypeError';
        if (signal.aborted || !retryable || attempt >= (this.options.maxRetries ?? 2)) {
          this.options.onEvent?.({
            type: 'failure',
            atMs: Date.now(),
            request: job.request,
            weight,
            attempt,
            error: details.name ?? 'Error',
          });
          throw error;
        }
        this.#retryCount++;
        this.#cooldownUntil = Date.now() + reconnectDelay(attempt, this.options.random);
        this.options.onEvent?.({
          type: 'retry',
          atMs: Date.now(),
          request: job.request,
          weight,
          attempt,
          error: details.name ?? 'Error',
        });
      }
    }
  }
  dispose() {
    this.#disposed = true;
    for (const job of this.#jobs.values()) job.controller.abort();
    this.#jobs.clear();
  }
}
