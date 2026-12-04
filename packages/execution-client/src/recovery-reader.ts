import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import {
  TESTNET_ENVIRONMENT,
  executionScopeSchema,
  fillsSchema,
  orderStatusResponseSchema,
  recoveryRequestSchema,
  reconcileIntent,
  compareExact,
  unknownRecovery,
  type ExecutionScope,
  type PendingIntent,
} from '@stockperp/execution-domain';
import { BrowserIntentJournal, recoveryToken } from './journal';
import { TestnetRecoveryTransport } from './http';
import type { RequestPriority } from './rate-budget';

export type RecoverySource = {
  request(
    input: unknown,
    signal?: AbortSignal,
    priority?: RequestPriority,
  ): Promise<{
    network: string;
    endpoint: string;
    request: unknown;
    startedAtMs: number;
    receivedAtMs: number;
    data: unknown;
  }>;
};
/** One scope per session. Disconnect/identity change must close this session and construct another. */
export class RecoverySession {
  private readonly controller = new AbortController();
  private readonly scope: ExecutionScope;
  private readonly source: RecoverySource;
  constructor(
    private readonly journal: BrowserIntentJournal,
    scope: ExecutionScope,
    source?: RecoverySource,
  ) {
    this.scope = executionScopeSchema.parse(scope);
    this.source = source ?? new TestnetRecoveryTransport(this.scope);
  }
  close() {
    this.controller.abort();
  }
  async recover(clientIntentId: string, window?: { start: number; end: number }) {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    const token = recoveryToken(),
      intent = await this.journal.startRecovery(this.scope, clientIntentId, token);
    let priority: RequestPriority | undefined;
    const query = async (input: unknown) => {
      signal.throwIfAborted();
      const request = recoveryRequestSchema.parse(input),
        result = await this.source.request(request, signal, priority);
      signal.throwIfAborted();
      if (
        result.network !== EXECUTION_PROFILE.network ||
        result.endpoint !== TESTNET_ENVIRONMENT.infoUrl ||
        JSON.stringify(recoveryRequestSchema.parse(result.request)) !== JSON.stringify(request) ||
        !Number.isSafeInteger(result.startedAtMs) ||
        !Number.isSafeInteger(result.receivedAtMs) ||
        result.receivedAtMs < result.startedAtMs ||
        result.receivedAtMs > Date.now()
      )
        throw new Error('RECOVERY_SOURCE_MISMATCH');
      return result.data;
    };
    let apply: (current: PendingIntent) => PendingIntent;
    try {
      const status = await query({
        type: 'orderStatus',
        user: this.scope.account,
        oid: intent.cloid,
      });
      const reported = orderStatusResponseSchema.safeParse(status);
      // A cheap status probe promotes changed/uncertain financial outcomes, never routine polls.
      if (
        !reported.success ||
        reported.data.status !== 'order' ||
        reported.data.order.status !== 'open' ||
        compareExact(reported.data.order.order.sz, reported.data.order.order.origSz) !== 0 ||
        intent.phase !== 'open' ||
        intent.filledSize !== '0'
      )
        priority = 'normal';
      // An identity-checked terminal status does not need the entire resting-order list.
      // It still needs fill history below: cancellation may have raced a partial/full fill.
      const terminal = reconcileIntent(intent, {
        scope: this.scope,
        clientIntentId,
        cloid: intent.cloid,
        observedAtMs: Date.now(),
        status,
        openOrders: [],
        fills: [],
      });
      const openOrders = ['filled', 'canceled', 'rejected'].includes(terminal.phase)
        ? []
        : await query({
            type: 'frontendOpenOrders',
            user: this.scope.account,
            dex: intent.seed.reference.key.dex,
          });
      // Two agreeing order sources can prove an entirely unfilled resting order.
      // Do not scan this account's fill history on every poll of that order.
      // Partial/terminal/unknown/conflicting evidence still takes the full fill path.
      const unfilled = reconcileIntent(intent, {
        scope: this.scope,
        clientIntentId,
        cloid: intent.cloid,
        observedAtMs: Date.now(),
        status,
        openOrders,
        fills: [],
      });
      if (
        reported.success &&
        reported.data.status === 'order' &&
        reported.data.order.status === 'open' &&
        unfilled.phase === 'open' &&
        unfilled.filledSize === '0' &&
        !intent.fills.length
      ) {
        return this.journal.commitRecovery(
          this.scope,
          clientIntentId,
          token,
          intent.revision,
          (current) => (signal.aborted ? current : unfilled),
        );
      }
      // Conflicting open-order evidence also needs a full, timely financial reconciliation.
      priority = 'normal';
      const endTime = window?.end ?? Date.now();
      let cursor = Math.min(window?.start ?? Infinity, Math.max(0, intent.createdAtMs - 120_000)),
        complete = false;
      const fills: unknown[] = [];
      // Inclusive boundary overlap is deliberate. The reducer deduplicates by coin/oid/tid.
      for (let page = 0; page < 32; page++) {
        const rows = fillsSchema.parse(
          await query({
            type: 'userFillsByTime',
            user: this.scope.account,
            startTime: cursor,
            endTime,
            aggregateByTime: false,
          }),
        );
        if (rows.some((r) => r.time < cursor || r.time > endTime))
          throw new Error('FILL_PAGE_RANGE');
        fills.push(...rows);
        if (fills.length >= 10_000) throw new Error('FILL_HISTORY_LIMIT');
        // Conservative 500 threshold also covers the generic time-pagination limit.
        if (rows.length < 500) {
          complete = true;
          break;
        }
        const last = Math.max(...rows.map((r) => r.time));
        if (last <= cursor) throw new Error('FILL_PAGE_NO_PROGRESS');
        cursor = last;
      }
      if (!complete) throw new Error('FILL_PAGE_LIMIT');
      signal.throwIfAborted();
      apply = (current) =>
        reconcileIntent(current, {
          scope: this.scope,
          clientIntentId,
          cloid: intent.cloid,
          observedAtMs: Date.now(),
          status,
          openOrders,
          fills,
        });
    } catch (error) {
      signal.throwIfAborted();
      // Local admission deferral provides no new exchange evidence; retain the last known state.
      if (error instanceof Error && error.message === 'RATE_LIMIT_WAIT') throw error;
      // Never persist raw server errors, signatures, wallet payloads or response bodies.
      const reason =
        error instanceof Error &&
        [
          'RECOVERY_SOURCE_MISMATCH',
          'FILL_PAGE_RANGE',
          'FILL_HISTORY_LIMIT',
          'FILL_PAGE_NO_PROGRESS',
          'FILL_PAGE_LIMIT',
        ].includes(error.message)
          ? error.message
          : 'RECOVERY_QUERY_FAILED';
      apply = (current) => unknownRecovery(current, reason, Date.now());
    }
    signal.throwIfAborted();
    // Storage failure is propagated once; never retry it as a different recovery outcome.
    return this.journal.commitRecovery(
      this.scope,
      clientIntentId,
      token,
      intent.revision,
      (current) => (signal.aborted ? current : apply(current)),
    );
  }
}
