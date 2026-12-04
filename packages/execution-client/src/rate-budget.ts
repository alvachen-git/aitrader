import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';

export type RequestPriority = 'background' | 'normal' | 'cancel';
export class RateLimitWaitError extends Error {
  constructor(readonly retryAfterMs = 1000) {
    super('RATE_LIMIT_WAIT');
  }
}
type Bucket = {
  at: number;
  weight: number;
  id?: string | undefined;
  priority?: RequestPriority | undefined;
};
export type RateState = {
  buckets: Bucket[];
  blockedUntil: number;
  strikes: number;
  lastFailure: number;
  used: number;
  cap: number | null;
  quotaAt: number;
  lastSlow: number;
};
const stateSchema = z.object({
  buckets: z.array(
    z.object({
      at: z.number().finite(),
      weight: z.number().nonnegative().finite(),
      id: z.string().optional(),
      priority: z.enum(['background', 'normal', 'cancel']).optional(),
    }),
  ),
  blockedUntil: z.number().finite(),
  strikes: z.number().int().nonnegative(),
  lastFailure: z.number().finite(),
  used: z.number().nonnegative().finite(),
  cap: z.number().nonnegative().finite().nullable(),
  quotaAt: z.number().finite(),
  lastSlow: z.number().finite(),
});
export const emptyRateState = (): RateState => ({
  buckets: [],
  blockedUntil: 0,
  strikes: 0,
  lastFailure: 0,
  used: 0,
  cap: null,
  quotaAt: 0,
  lastSlow: 0,
});
export function infoWeight(type: string) {
  return [
    'l2Book',
    'allMids',
    'clearinghouseState',
    'orderStatus',
    'spotClearinghouseState',
    'exchangeStatus',
  ].includes(type)
    ? 2
    : type === 'userRole'
      ? 60
      : 20;
}
export function responseWeight(type: string, data: unknown) {
  if (!Array.isArray(data)) return 0;
  if (type === 'candleSnapshot') return Math.ceil(data.length / 60);
  return ['recentTrades', 'historicalOrders', 'userFills', 'userFillsByTime'].includes(type)
    ? Math.ceil(data.length / 20)
    : 0;
}
export function responseAllowance(request: {
  type: string;
  req?: { interval?: string; startTime: number; endTime: number };
}) {
  if (['historicalOrders', 'userFills', 'userFillsByTime'].includes(request.type)) return 100;
  if (request.type === 'recentTrades') return 50;
  if (request.type === 'candleSnapshot' && request.req) {
    const ms: Record<string, number> = {
      '15m': 900_000,
      '1h': 3_600_000,
      '4h': 14_400_000,
      '1d': 86_400_000,
    };
    return Math.ceil(
      Math.min(
        5000,
        Math.ceil(
          (request.req.endTime - request.req.startTime) /
            (ms[request.req.interval ?? ''] ?? 900_000),
        ) + 1,
      ) / 60,
    );
  }
  return 0;
}
export function retryAfterMs(value: string | null, now = Date.now()) {
  if (!value) return 0;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}
export function limitedResponse(raw: unknown) {
  // Inspect only errors, not user/order fields, and never persist their text.
  const r = raw as { status?: string; response?: unknown } | null;
  if (!r || typeof r !== 'object') return false;
  const errors: unknown[] = r.status === 'err' ? [r.response] : [];
  const statuses = (r.response as { data?: { statuses?: unknown[] } } | null)?.data?.statuses;
  for (const s of statuses ?? [])
    if (s && typeof s === 'object' && 'error' in s) errors.push(s.error);
  return errors.some(
    (e) =>
      typeof e === 'string' && /rate.?limit|too many requests|request limit|congestion/i.test(e),
  );
}
export function penalize(state: RateState, now: number, retry = 0): RateState {
  const strikes = now - state.lastFailure > 60_000 ? 1 : Math.min(6, state.strikes + 1);
  return {
    ...state,
    strikes,
    lastFailure: now,
    blockedUntil: Math.max(state.blockedUntil, now + Math.max(retry, 1000 * 2 ** strikes)),
  };
}
export function takeWeight(state: RateState, cost: number, priority: RequestPriority, now: number) {
  const buckets = state.buckets.filter((b) => b.at > now - 60_000);
  const budget = priority === 'cancel' ? 1200 : priority === 'normal' ? 1050 : 900;
  // A separate background allowance leaves room for three foreground BTC round trips.
  // Foreground traffic does not itself consume that allowance; reconciliation can still run
  // after a trade. Legacy unclassified entries are counted conservatively until they expire.
  const isBackground = (b: Bucket) => !b.priority || b.priority === 'background';
  let used = buckets.reduce((n, b) => n + b.weight, 0),
    background = buckets.filter(isBackground).reduce((n, b) => n + b.weight, 0),
    wait = Math.max(0, state.blockedUntil - now);
  const foregroundActive = buckets.some((b) => b.priority === 'normal' || b.priority === 'cancel');
  const overBudget = () =>
    used + cost > budget ||
    (priority === 'background' && foregroundActive && background + cost > 200);
  if (overBudget()) {
    for (const b of buckets) {
      used -= b.weight;
      if (isBackground(b)) background -= b.weight;
      wait = Math.max(wait, b.at + 60_000 - now);
      if (!overBudget()) break;
    }
  }
  if (!wait) buckets.push({ at: now, weight: cost, priority });
  return { state: { ...state, buckets }, wait };
}
export function takeAction(state: RateState, cancel: boolean, now: number, count = 1) {
  const buckets = state.buckets.filter((b) => b.at > now - 1000);
  let wait = Math.max(0, state.blockedUntil - now);
  // Six normal slots, plus two cancellation slots. All signers for this account share them.
  if (buckets.length >= (cancel ? 8 : 6)) wait = Math.max(wait, buckets[0]!.at + 1000 - now);
  const cap =
    state.cap === null ? null : cancel ? Math.min(state.cap + 100_000, state.cap * 2) : state.cap;
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) throw new Error('BATCH_SIZE');
  if (count > 1 && (cap === null || state.used + count > cap))
    throw new Error('BATCH_QUOTA_UNAVAILABLE');
  const slow = cap === null || state.used >= cap;
  if (slow) wait = Math.max(wait, state.lastSlow + 10_000 - now);
  return {
    wait,
    state: wait
      ? { ...state, buckets }
      : {
          ...state,
          buckets: [...buckets, { at: now, weight: 1 }],
          used: state.used + count,
          lastSlow: slow ? now : state.lastSlow,
        },
  };
}
const quotaSchema = z.object({
  nRequestsUsed: z.number().int().nonnegative().safe(),
  nRequestsCap: z.number().int().nonnegative().safe(),
  nRequestsSurplus: z.number().int().nonnegative().safe(),
});
export function mergeQuota(state: RateState, raw: unknown, now: number) {
  const q = quotaSchema.parse(raw);
  // Do not roll back locally consumed permits with a concurrent/stale server snapshot.
  // This can underuse quota after abandoned work; it cannot erase possibly sent actions.
  return {
    ...state,
    cap: q.nRequestsCap,
    used: Math.max(state.used, q.nRequestsUsed),
    quotaAt: now,
  };
}

/** Origin-wide budgets are durable across tabs/reloads; they cannot coordinate other clients on this IP. */
export class BrowserRateBudget {
  private async update<T>(
    keys: string[],
    fn: (states: RateState[]) => { states: RateState[]; value: T },
  ): Promise<T> {
    if (!globalThis.indexedDB) throw new Error('STORAGE_UNAVAILABLE');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(`stockperp-${EXECUTION_PROFILE.network}-limits-v1`, 1);
      let failed = false;
      const timer = setTimeout(() => {
        failed = true;
        reject(new Error('STORAGE_OPEN_TIMEOUT'));
      }, 5000);
      r.onupgradeneeded = () => r.result.createObjectStore('limits');
      r.onblocked = () => {
        failed = true;
        clearTimeout(timer);
        reject(new Error('STORAGE_BLOCKED'));
      };
      r.onerror = () => {
        clearTimeout(timer);
        reject(new Error('STORAGE_OPEN_FAILED'));
      };
      r.onsuccess = () => {
        clearTimeout(timer);
        if (failed) r.result.close();
        else resolve(r.result);
      };
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('limits', 'readwrite'),
          store = tx.objectStore('limits');
        const requests = keys.map((k) => store.get(k));
        let ready = 0,
          value: T,
          failure: unknown;
        for (const r of requests)
          r.onsuccess = () => {
            if (++ready !== requests.length) return;
            try {
              const result = fn(
                requests.map((r) =>
                  r.result === undefined ? emptyRateState() : stateSchema.parse(r.result),
                ),
              );
              result.states.forEach((s, i) => store.put(stateSchema.parse(s), keys[i]!));
              value = result.value;
            } catch (e) {
              failure = e;
              tx.abort();
            }
          };
        tx.oncomplete = () => resolve(value);
        tx.onabort = () => reject(failure ?? new Error('STORAGE_TRANSACTION_FAILED'));
        tx.onerror = () => {
          failure ??= new Error('STORAGE_TRANSACTION_FAILED');
        };
      });
    } finally {
      db.close();
    }
  }
  private async wait(
    attempt: () => Promise<number>,
    deadline: number,
    signal?: AbortSignal,
    waiting?: (retryAfterMs: number) => void,
  ) {
    let notified = false,
      retryAfterMs = 1000;
    for (;;) {
      signal?.throwIfAborted();
      if (Date.now() >= deadline) throw new RateLimitWaitError(retryAfterMs);
      const delay = await attempt();
      retryAfterMs = delay;
      signal?.throwIfAborted();
      if (!delay) {
        if (notified) waiting?.(0);
        return;
      }
      // The first estimate can change as concurrent requests acquire capacity.
      // Keep the observer current and explicitly leave the waiting state on admission.
      waiting?.(delay);
      notified = true;
      // Do not hold an IDB transaction or a Web Lock while waiting.
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', stop);
          reject(signal?.reason);
        };
        const timer = setTimeout(
          () => {
            signal?.removeEventListener('abort', stop);
            resolve();
          },
          Math.min(delay, 250, Math.max(1, deadline - Date.now())),
        );
        signal?.addEventListener('abort', stop, { once: true });
        if (signal?.aborted) stop();
      });
    }
  }
  async read(
    cost: number,
    priority: RequestPriority,
    signal?: AbortSignal,
    waiting?: (retryAfterMs: number) => void,
  ) {
    const id = crypto.randomUUID();
    try {
      await this.wait(
        () =>
          this.update(['ip'], ([s]) => {
            const r = takeWeight(s!, cost, priority, Date.now());
            if (r.wait && priority === 'background') throw new RateLimitWaitError(r.wait);
            if (!r.wait) r.state.buckets[r.state.buckets.length - 1]!.id = id;
            return { states: [r.state], value: r.wait };
          }),
        Date.now() + 8000,
        signal,
        waiting,
      );
      return id;
    } catch (error) {
      // The permit is not returned to the transport, so no HTTP request can have used it.
      // This also covers abort between the IDB admission commit and wait() returning.
      await this.settle(id, 0).catch(() => undefined);
      throw error;
    }
  }
  action(
    account: string,
    cancel: boolean,
    deadline: number,
    signal?: AbortSignal,
    waiting?: () => void,
    count = 1,
  ) {
    return this.wait(
      () =>
        this.update(
          [
            'ip',
            'action:' + account.toLowerCase(),
            'backoff:' + account.toLowerCase() + (cancel ? ':cancel' : ':order'),
          ],
          ([ip, accountState, backoff]) => {
            const a = takeAction(accountState!, cancel, Date.now(), count);
            const b = takeWeight(
              ip!,
              1 + Math.floor(count / 40),
              cancel ? 'cancel' : 'normal',
              Date.now(),
            );
            const wait = Math.max(a.wait, b.wait, backoff!.blockedUntil - Date.now());
            return {
              states: wait ? [ip!, accountState!, backoff!] : [b.state, a.state, backoff!],
              value: wait,
            };
          },
        ),
      deadline,
      signal,
      waiting,
    );
  }
  quota(account: string, raw: unknown) {
    return this.update(['action:' + account.toLowerCase()], ([s]) => ({
      states: [mergeQuota(s!, raw, Date.now())],
      value: undefined,
    }));
  }
  invalidateQuota(account: string) {
    return this.update(['action:' + account.toLowerCase()], ([s]) => ({
      states: [{ ...s!, cap: null, quotaAt: Date.now() }],
      value: undefined,
    }));
  }
  quotaAge(account: string) {
    return this.update(['action:' + account.toLowerCase()], ([s]) => ({
      states: [s!],
      value: Date.now() - s!.quotaAt,
    }));
  }
  settle(id: string, cost: number) {
    return this.update(['ip'], ([s]) => ({
      states: [
        {
          ...s!,
          buckets: s!.buckets
            .filter((b) => b.at > Date.now() - 60_000)
            .map((b) => (b.id === id ? { ...b, weight: cost } : b)),
        },
      ],
      value: undefined,
    }));
  }
  penalize(account?: string, retry = 0, cancel = false) {
    return this.update(
      [account ? 'backoff:' + account.toLowerCase() + (cancel ? ':cancel' : ':order') : 'ip'],
      ([s]) => ({ states: [penalize(s!, Date.now(), retry)], value: undefined }),
    );
  }
}
export const browserRateBudget = new BrowserRateBudget();
