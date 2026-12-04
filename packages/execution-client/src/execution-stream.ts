import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { createBudgetedSocket } from './socket-budget';
import { RateLimitWaitError } from './rate-budget';
import { z } from 'zod';
import { decodeHistoricalOrders } from './order-history';
import { addressSchema, executionEventSchema } from '@stockperp/execution-domain';

export const TESTNET_EXECUTION_WS_URL = EXECUTION_PROFILE.wsUrl;
export const EXECUTION_SYNC_INTERVAL_MS = 8000;
export type ExecutionLiveState = Readonly<{
  phase: 'connecting' | 'syncing' | 'live' | 'reconnecting' | 'degraded' | 'closed';
  reason: string | null;
  acknowledgements: number;
  lastSyncAt: number | null;
  lastMessageAt: number | null;
}>;
export type ExecutionSyncRequest = { orderIds: readonly number[]; force: boolean };
const ackSchema = z.object({
  channel: z.literal('subscriptionResponse'),
  data: z.object({
    method: z.literal('subscribe'),
    subscription: z.object({
      type: z.enum(['orderUpdates', 'userFills']),
      user: addressSchema,
      aggregateByTime: z.boolean().optional(),
    }),
  }),
});

/** Order reports paint independently; REST still reconciles financial state and persisted recovery. */
export class TestnetExecutionStream<T> {
  private socket: WebSocket | null = null;
  private stopped = true;
  private generation = 0;
  private ack = new Set<string>();
  private seen = new Set<string>();
  private connectionStarted = 0;
  private attempt = 0;
  private failures = 0;
  private pending = false;
  private force = false;
  private orderIds = new Set<number>();
  private running = false;
  private hidden = false;
  private notBefore = 0;
  private verified = false;
  private syncAbort: AbortController | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private reconnect: ReturnType<typeof setTimeout> | null = null;
  private work: ReturnType<typeof setTimeout> | null = null;
  private state: ExecutionLiveState = {
    phase: 'closed',
    reason: null,
    acknowledgements: 0,
    lastSyncAt: null,
    lastMessageAt: null,
  };
  private readonly user: string;
  constructor(
    account: string,
    private readonly synchronize: (
      signal: AbortSignal,
      request: ExecutionSyncRequest,
    ) => Promise<{ value: T; complete: boolean; more?: boolean; retryAfterMs?: number }>,
    private readonly publish: (state: ExecutionLiveState, value?: T) => void,
    private readonly createSocket: (url: string) => WebSocket = createBudgetedSocket,
    private readonly random: () => number = Math.random,
    private readonly report?: (event: z.infer<typeof executionEventSchema>) => void,
  ) {
    this.user = addressSchema.parse(account).toLowerCase();
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
    this.heartbeat = setInterval(() => this.tick(), 5000);
    // Periodic reconciliation covers silent gaps, account changes and rejected WS subscriptions.
    this.poll = setInterval(() => this.refresh(), 30_000);
  }
  close() {
    if (this.stopped) return;
    this.stopped = true;
    this.generation++;
    this.syncAbort?.abort();
    this.socket?.close();
    this.socket = null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.poll) clearInterval(this.poll);
    if (this.work) clearTimeout(this.work);
    if (this.reconnect) clearTimeout(this.reconnect);
    this.work = this.reconnect = null;
    this.seen.clear();
    this.ack.clear();
    this.orderIds.clear();
    this.emit({ phase: 'closed', acknowledgements: 0, reason: null });
  }
  refresh(urgent = false) {
    if (this.stopped) return;
    if (urgent) {
      this.notBefore = Math.min(this.notBefore, Date.now());
      // Reschedule an already-armed background wait as well as the deadline.
      if (this.work) clearTimeout(this.work);
      this.work = null;
    }
    this.pending = true;
    this.force = true;
    this.schedule();
  }
  refreshOrder(oid: number) {
    if (this.stopped || !Number.isSafeInteger(oid) || oid < 0) return;
    this.orderIds.add(oid);
    this.pending = true;
    // A confirmed cancel gets prompt targeted reconciliation, without forcing a sweep
    // of every other local order or bypassing the account display's snapshot reuse.
    this.notBefore = Math.min(this.notBefore, Date.now());
    if (this.work) clearTimeout(this.work);
    this.work = null;
    this.schedule();
  }
  setHidden(hidden: boolean) {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    if (hidden) {
      if (this.work) clearTimeout(this.work);
      this.work = null;
      // Keep subscribed reports and pending identities; pause only automatic REST work.
      this.verified = false;
      this.emit({ phase: 'degraded', reason: 'TAB_HIDDEN' });
    } else this.refresh(true);
  }
  private emit(patch: Partial<ExecutionLiveState>, value?: T) {
    this.state = Object.freeze({ ...this.state, ...patch });
    this.publish(this.state, value);
  }
  private connect() {
    if (this.stopped) return;
    const generation = ++this.generation;
    this.ack.clear();
    this.seen.clear();
    this.verified = false;
    this.connectionStarted = Date.now();
    this.emit({
      phase: this.attempt ? 'reconnecting' : 'connecting',
      acknowledgements: 0,
      lastMessageAt: null,
    });
    try {
      const socket = this.createSocket(TESTNET_EXECUTION_WS_URL);
      this.socket = socket;
      const current = () =>
        !this.stopped && generation === this.generation && this.socket === socket;
      socket.addEventListener('open', () => {
        if (!current()) return;
        for (const type of ['orderUpdates', 'userFills'])
          socket.send(
            JSON.stringify({
              method: 'subscribe',
              subscription: {
                type,
                user: this.user,
                ...(type === 'userFills' ? { aggregateByTime: false } : {}),
              },
            }),
          );
        this.refresh();
      });
      socket.addEventListener('message', (event) => {
        if (current()) this.message(event.data);
      });
      socket.addEventListener('close', () => {
        if (current()) this.disconnect('STREAM_DISCONNECTED');
      });
      socket.addEventListener('error', () => {
        if (current()) this.disconnect('STREAM_DISCONNECTED');
      });
    } catch {
      this.disconnect('STREAM_UNAVAILABLE');
    }
    this.refresh();
  }
  private disconnect(reason: string) {
    if (this.stopped) return;
    this.generation++;
    this.syncAbort?.abort();
    const old = this.socket;
    this.socket = null;
    old?.close();
    this.ack.clear();
    this.verified = false;
    this.emit({ phase: 'reconnecting', reason, acknowledgements: 0 });
    if (this.reconnect) clearTimeout(this.reconnect);
    const delay =
      Math.min(30_000, 1000 * 2 ** Math.min(this.attempt++, 5)) * (0.8 + this.random() * 0.4);
    this.reconnect = setTimeout(() => {
      this.reconnect = null;
      this.connect();
    }, delay);
  }
  private message(data: unknown) {
    try {
      if (typeof data !== 'string' || data.length > 2_000_000)
        throw new Error('INVALID_STREAM_FRAME');
      const raw: unknown = JSON.parse(data);
      if (z.object({ channel: z.literal('pong') }).safeParse(raw).success) {
        this.emit({ lastMessageAt: Date.now() });
        return;
      }
      const ack = ackSchema.safeParse(raw);
      if (ack.success) {
        const s = ack.data.data.subscription;
        if (
          s.user.toLowerCase() !== this.user ||
          (s.type === 'userFills' && s.aggregateByTime === true)
        )
          throw new Error('STREAM_SCOPE_MISMATCH');
        this.ack.add(s.type);
        this.emit({ acknowledgements: this.ack.size, lastMessageAt: Date.now() });
        if (this.ack.size === 2) {
          this.attempt = 0;
          if (this.verified && !this.running && !this.pending && !this.hidden)
            this.emit({ phase: 'live', reason: null });
          else this.refresh();
        }
        return;
      }
      const event = executionEventSchema.parse(raw);
      if (event.channel === 'userFills' && event.data.user.toLowerCase() !== this.user)
        throw new Error('STREAM_SCOPE_MISMATCH');
      if (!this.ack.has(event.channel)) throw new Error('STREAM_BEFORE_SUBSCRIPTION');
      const keys =
        event.channel === 'orderUpdates'
          ? event.data.map((r) =>
              JSON.stringify([
                'order',
                r.order.coin,
                r.order.oid,
                r.status,
                r.statusTimestamp,
                r.order.sz,
              ]),
            )
          : event.data.fills.map((r) =>
              JSON.stringify([
                'fill',
                r.coin,
                r.oid,
                r.tid,
                r.time,
                r.sz,
                r.fee,
                r.feeToken,
                r.builderFee,
              ]),
            );
      let changed = event.channel === 'userFills' && event.data.isSnapshot === true;
      for (const key of keys) {
        if (!this.seen.has(key)) {
          changed = true;
          this.seen.add(key);
        }
        if (this.seen.size > 4096) this.seen.delete(this.seen.values().next().value!);
      }
      this.emit({ lastMessageAt: Date.now() });
      // Snapshot and delta are both invalidations, never additive balances or fills.
      if (changed) {
        // A validated account subscription is an exchange report, not an optimistic result.
        // Do not wait for the throttled account/recovery read to paint this order update.
        try {
          this.report?.(
            event.channel === 'orderUpdates'
              ? { ...event, data: decodeHistoricalOrders(event.data).rows }
              : event,
          );
        } catch {
          /* display observers cannot affect reconciliation */
        }
        const ids =
          event.channel === 'orderUpdates'
            ? event.data.map((r) => r.order.oid)
            : event.data.fills.map((r) => r.oid);
        for (const id of ids) {
          this.orderIds.add(id);
          if (this.orderIds.size > 4096) this.orderIds.delete(this.orderIds.values().next().value!);
        }
        if (this.state.reason === 'RATE_LIMIT_WAIT') this.refresh(true);
        else {
          this.pending = true;
          this.schedule();
        }
      }
    } catch {
      this.disconnect('INVALID_STREAM_FRAME');
    }
  }
  private tick() {
    if (this.stopped) return;
    const now = Date.now();
    if (this.socket && this.ack.size < 2 && now - this.connectionStarted >= 10_000) {
      this.disconnect('SUBSCRIPTION_TIMEOUT');
      return;
    }
    if (this.socket?.readyState === 1) {
      if (now - (this.state.lastMessageAt ?? this.connectionStarted) >= 45_000) {
        this.disconnect('HEARTBEAT_TIMEOUT');
        return;
      }
      // A ping every 5 seconds is small and detects an otherwise silent execution stream.
      try {
        this.socket.send(JSON.stringify({ method: 'ping' }));
      } catch {
        this.disconnect('STREAM_DISCONNECTED');
      }
    }
  }
  private schedule() {
    if (this.stopped || this.hidden || this.running || this.work || !this.pending) return;
    this.work = setTimeout(
      () => {
        this.work = null;
        void this.sync();
      },
      Math.max(150, this.notBefore - Date.now()),
    );
  }
  private async sync() {
    if (this.stopped || this.hidden || this.running || !this.pending) return;
    this.running = true;
    this.pending = false;
    const generation = this.generation,
      abort = new AbortController();
    const request = { orderIds: [...this.orderIds], force: this.force };
    this.orderIds.clear();
    this.force = false;
    this.syncAbort = abort;
    this.notBefore = Date.now() + EXECUTION_SYNC_INTERVAL_MS;
    this.emit({ phase: 'syncing' });
    try {
      const result = await this.synchronize(abort.signal, request);
      if (this.stopped || generation !== this.generation || abort.signal.aborted) return;
      this.failures = 0;
      this.verified = result.complete;
      if (result.more) this.pending = true;
      // A write in flight only defers read-only recovery; it is not a failed request
      // and should not make an already-confirmed terminal report wait another 8s.
      if (result.more && result.retryAfterMs !== undefined)
        this.notBefore = Date.now() + Math.max(250, result.retryAfterMs);
      this.emit(
        {
          lastSyncAt: Date.now(),
          phase: result.complete && this.ack.size === 2 && !this.hidden ? 'live' : 'degraded',
          reason: this.hidden
            ? 'TAB_HIDDEN'
            : result.complete
              ? this.ack.size === 2
                ? null
                : 'PUSH_UNAVAILABLE'
              : 'RECOVERY_PENDING',
        },
        result.value,
      );
    } catch (error) {
      if (this.stopped || generation !== this.generation) return;
      this.force = true;
      this.verified = false;
      this.pending = true;
      // Local budget deferral is scheduled at its next eligible time, not exponential network backoff.
      this.notBefore =
        Date.now() +
        (error instanceof RateLimitWaitError
          ? Math.max(500, error.retryAfterMs)
          : Math.min(30_000, 3000 * 2 ** Math.min(this.failures++, 4)));
      this.emit({
        phase: 'degraded',
        reason: error instanceof RateLimitWaitError ? 'RATE_LIMIT_WAIT' : 'SYNC_FAILED',
      });
    } finally {
      this.running = false;
      if (this.syncAbort === abort) this.syncAbort = null;
      this.schedule();
    }
  }
}
