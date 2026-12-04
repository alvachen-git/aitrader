import {
  assertWriteAccess,
  assertOpeningAccess,
  assertBatchOpeningLimits,
} from '@stockperp/execution-domain';
import { assertTrialCapacity } from './trial-guard';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';
import {
  SESSION_NAME,
  addressSchema,
  safeUnsigned,
  blocksNewOrder,
  decodeExecutionResponse,
  orderStatusResponseSchema,
  testnetCacheKey,
  addExact,
  compareExact,
  immutable,
  type PendingIntent,
  type CancelRecord,
  type DraftInput,
  type ExecutionScope,
} from '@stockperp/execution-domain';
import { browserRateBudget, type RequestPriority } from './rate-budget';
import { BrowserIntentJournal } from './journal';
import { intentNeedsRecovery } from './indexed-journal';
import { ExecutionQueue } from './execution-queue';
import { workSchema } from './execution-work';
import {
  TestnetAccountTransport,
  TestnetExchangeTransport,
  TestnetRecoveryTransport,
  awaitSharedRead,
} from './http';
import { TestnetPublicReader } from './reader';
import { RecoverySession, type RecoverySource } from './recovery-reader';
import { SessionAgent } from './wallet/session-agent';
import { awaitWalletRead, createReadOnlyWalletProvider } from './wallet/policy';
import { ExecutionSigner } from './wallet/signer';
import type { SigningBinding } from './wallet/types';
import { ReadBatch, operationProgress, type OperationObserver } from './read-batch';
import {
  readTradeFacts,
  previewTrade,
  clearingSchema,
  ordersSchema,
  type TradingPreview,
  type TradeFacts,
} from './trading-risk';
import { readTradingFunds, type TradingFunds } from './trading-funds';
import { decodeRecentFills } from './recent-fills';
import { decodeHistoricalOrders, type OrderUpdate } from './order-history';
import {
  TestnetExecutionStream,
  type ExecutionLiveState,
  type ExecutionSyncRequest,
} from './execution-stream';

const agentsSchema = z.array(
  z.looseObject({ address: addressSchema, name: z.string(), validUntil: safeUnsigned.nullable() }),
);
export type BatchPreview = Readonly<{
  id: string;
  coin: string;
  rows: readonly TradingPreview[];
  fundsRequired: string;
  notional: string;
  expiresAt: number;
}>;
export type BatchResult = {
  scope: ExecutionScope;
  batchId: string;
  intents: PendingIntent[];
  cancels: CancelRecord[];
};
export class ExecutionTrading {
  #batchReviews = new WeakSet<BatchPreview>();
  #batchSubmitted = new WeakMap<BatchPreview, Promise<BatchResult>>();
  readonly journal = new BrowserIntentJournal();
  readonly reader = new TestnetPublicReader();
  readonly account: TestnetAccountTransport;
  readonly exchange: TestnetExchangeTransport;
  readonly abort = new AbortController();
  readonly queue: ExecutionQueue;
  #submitted = new WeakMap<
    TradingPreview,
    Promise<Awaited<ReturnType<ExecutionTrading['executeSubmit']>>>
  >();
  #agent: SessionAgent | null = null;
  #signer: ExecutionSigner;
  #stop: () => void;
  #pendingApproval = false;
  #busy = false;
  #activityEpoch = 0;
  #live: TestnetExecutionStream<Awaited<ReturnType<ExecutionTrading['dashboard']>>> | null = null;
  #visibilityCleanup: (() => void) | null = null;
  #automaticRecovery: Promise<{ complete: boolean; more: boolean; urgent?: boolean }> | null = null;
  #recoveryAbort: AbortController | null = null;
  #checked = new Map<string, number>();
  #settled = new Set<string>();
  #dirtyOrders = new Set<number>();
  #previewFacts: { key: string; at: number; facts: TradeFacts } | null = null;
  #factsEpoch = 0;
  #financialInvalidatedAt = 0;
  #externalOrdersVersion = 0;
  #externalOrdersVerifiedVersion = 0;
  #lastDashboard: Awaited<ReturnType<ExecutionTrading['readDashboard']>> | null = null;
  #dashboardFlight: {
    coin: string;
    epoch: number;
    value: Promise<Awaited<ReturnType<ExecutionTrading['readDashboard']>>>;
  } | null = null;
  #dashboardRegistry: {
    value: Awaited<ReturnType<TestnetPublicReader['loadRegistry']>>;
    at: number;
  } | null = null;
  constructor(readonly binding: SigningBinding) {
    this.account = new TestnetAccountTransport(binding.account);
    this.exchange = new TestnetExchangeTransport({ account: binding.account });
    this.queue = new ExecutionQueue(this.journal, binding.account);
    this.#signer = new ExecutionSigner(binding);
    this.#stop = binding.onInvalidate(() => this.close());
  }
  get session() {
    return {
      ready: this.#agent?.ready ?? false,
      expiresAt: this.#agent?.expiresAt ?? null,
      pending: this.#pendingApproval,
    };
  }
  close() {
    this.invalidatePreviewFacts();
    this.queue.close();
    this.stopLive();
    this.reader.invalidateTradingRegistry(false);
    this.exchange.close();
    this.abort.abort();
    this.#agent?.destroy();
    this.#signer.dispose();
    this.#stop?.();
  }
  stopLive() {
    this.#visibilityCleanup?.();
    this.#visibilityCleanup = null;
    const live = this.#live;
    this.#live = null;
    live?.close();
  }
  watch(
    coin: string,
    publish: (
      state: ExecutionLiveState,
      view?: Awaited<ReturnType<ExecutionTrading['dashboard']>>,
    ) => void,
    ordersChanged?: (orders: OrderUpdate[]) => void,
  ) {
    this.assert();
    this.stopLive();
    const live = new TestnetExecutionStream(
      this.binding.account,
      async (signal, request) => {
        const epoch = this.#activityEpoch;
        const recovery = await this.recoverAll({ automatic: true, signal, request });
        signal.throwIfAborted();
        this.assert();
        // Drain pending order evidence first; do not reread the same balance for every row.
        // The retained display keeps its original timestamp and cannot make sync LIVE.
        const cached = this.#lastDashboard;
        const externalOrdersVersion = this.#externalOrdersVersion;
        let value;
        if (
          cached?.market.reference.key.coin === coin &&
          (recovery.more ||
            (Date.now() >= cached.receivedAt &&
              Date.now() - cached.receivedAt < 30_000 &&
              cached.receivedAt >= this.#financialInvalidatedAt))
        ) {
          value = { ...cached, journals: await this.journal.all(this.binding.account) };
          // Order-list age is independent of financial age. A recent submit preflight
          // already refreshed balances; refreshing only resting orders avoids reading
          // mode/balances again merely because that list reached its periodic deadline.
          if (
            !recovery.more &&
            (Date.now() - cached.ordersReceivedAt >= 30_000 ||
              externalOrdersVersion > this.#externalOrdersVerifiedVersion)
          ) {
            const orders = await this.account.request(
              {
                type: 'frontendOpenOrders',
                user: this.binding.account,
                dex: cached.market.reference.key.dex,
              },
              signal,
              'background',
            );
            value = {
              ...value,
              orders: ordersSchema.parse(orders.data),
              ordersReceivedAt: orders.startedAtMs,
            };
            if (this.#lastDashboard === cached && epoch === this.#activityEpoch) {
              this.#lastDashboard = value;
              this.#externalOrdersVerifiedVersion = externalOrdersVersion;
            }
          }
        } else {
          value = await this.dashboard(coin, signal, !recovery.urgent);
          if (value.orders !== null && epoch === this.#activityEpoch)
            this.#externalOrdersVerifiedVersion = externalOrdersVersion;
        }
        // A pre-action snapshot must not replace the result of a newer user action.
        if (epoch !== this.#activityEpoch || this.#busy) throw new Error('SNAPSHOT_SUPERSEDED');
        const complete =
          recovery.complete &&
          value.orders !== null &&
          value.clearing !== null &&
          value.funding !== null;
        return {
          value,
          complete,
          more: recovery.more,
          ...(recovery.retryAfterMs !== undefined ? { retryAfterMs: recovery.retryAfterMs } : {}),
        };
      },
      (state, view) => {
        if (['reconnecting', 'degraded'].includes(state.phase))
          this.reader.invalidateTradingRegistry(false);
        if (this.#live === live && this.binding.isCurrent()) publish(state, view);
      },
      undefined,
      undefined,
      (event) => {
        if (EXECUTION_PROFILE.trial) {
          const filled =
            event.channel === 'userFills'
              ? event.data.fills.map((f) => f.oid)
              : event.data
                  .filter(
                    (o) => o.status === 'filled' || compareExact(o.order.sz, o.order.origSz) !== 0,
                  )
                  .map((o) => o.order.oid);
          if (filled.length)
            void this.journal
              .noteTrialFills(this.binding.account, filled)
              .catch(() => this.close());
        }
        if (
          event.channel === 'userFills'
            ? event.data.fills.length > 0
            : event.data.some(
                (r) =>
                  !['open', 'canceled'].includes(r.status) ||
                  compareExact(r.order.sz, r.order.origSz) !== 0,
              )
        )
          this.#financialInvalidatedAt = Date.now();
        if (
          event.channel === 'userFills' ||
          event.data.some(
            (r) =>
              !['open', 'canceled'].includes(r.status) ||
              compareExact(r.order.sz, r.order.origSz) !== 0,
          )
        )
          this.invalidatePreviewFacts();
        if (this.#live === live && this.binding.isCurrent() && event.channel === 'orderUpdates')
          ordersChanged?.(event.data);
      },
    );
    this.#live = live;
    const visibility = () => live.setHidden(document.hidden);
    if (typeof document !== 'undefined') {
      visibility();
      document.addEventListener('visibilitychange', visibility);
      this.#visibilityCleanup = () => document.removeEventListener('visibilitychange', visibility);
    }
    live.start();
    return () => {
      if (this.#live === live) this.stopLive();
    };
  }
  private assert() {
    this.abort.signal.throwIfAborted();
    if (!this.binding.isCurrent()) throw new Error('SIGNING_CONTEXT_CHANGED');
  }
  private invalidatePreviewFacts() {
    this.#factsEpoch++;
    this.#previewFacts = null;
  }
  private async lock<T>(fn: () => Promise<T>, automatic = false): Promise<T> {
    // User actions interrupt read-only recovery, then wait for its lock to release.
    if (!automatic && this.#automaticRecovery) {
      this.#recoveryAbort?.abort();
      await this.#automaticRecovery.catch(() => undefined);
    }
    this.assert();
    if (this.#busy) throw new Error('ACTION_IN_PROGRESS');
    if (!automatic) {
      this.invalidatePreviewFacts();
      this.#activityEpoch++;
      this.#dashboardRegistry = null;
    }
    this.#busy = true;
    try {
      if (!navigator.locks) throw new Error('CROSS_TAB_LOCK_UNAVAILABLE');
      return await navigator.locks.request(
        `stockperp-${EXECUTION_PROFILE.network}-trade:` + this.binding.account,
        { mode: 'exclusive', ifAvailable: true },
        async (lock) => {
          if (!lock) throw new Error('OTHER_TAB_BUSY');
          this.assert();
          return fn();
        },
      );
    } finally {
      this.#busy = false;
    }
  }
  private async checkWallet(signal = this.abort.signal) {
    this.assert();
    const provider = createReadOnlyWalletProvider(this.binding.provider);
    const [accounts, chain] = await awaitWalletRead(
      () =>
        Promise.all([
          provider.request({ method: 'eth_accounts' }),
          provider.request({ method: 'eth_chainId' }),
        ]),
      signal,
    );
    this.assert();
    if (
      !Array.isArray(accounts) ||
      typeof accounts[0] !== 'string' ||
      accounts[0].toLowerCase() !== this.binding.account.toLowerCase()
    )
      throw new Error('ACCOUNT_CHANGED');
    if (
      typeof chain !== 'string' ||
      !/^0x[0-9a-f]+$/i.test(chain) ||
      BigInt(chain) !== BigInt(this.binding.chainId)
    )
      throw new Error('WALLET_CHAIN_CHANGED');
  }
  private async executionPermit(
    cancel: boolean,
    deadline: number,
    signal: AbortSignal,
    observe?: OperationObserver,
    count = 1,
  ) {
    signal.throwIfAborted();
    if ((await browserRateBudget.quotaAge(this.binding.account)) > 30_000) {
      try {
        const result = await this.account.request(
          { type: 'userRateLimit', user: this.binding.account },
          signal,
          cancel ? 'cancel' : 'normal',
        );
        await browserRateBudget.quota(this.binding.account, result.data);
      } catch {
        signal.throwIfAborted(); // Missing quota uses the conservative one-per-10s lane.
        await browserRateBudget.invalidateQuota(this.binding.account);
      }
    }
    await browserRateBudget.action(
      this.binding.account,
      cancel,
      deadline,
      signal,
      () => operationProgress(observe, 'throttled'),
      count,
    );
    operationProgress(observe, 'checking');
  }
  private masterScope(): ExecutionScope {
    return {
      network: EXECUTION_PROFILE.network,
      account: this.binding.account,
      signer: this.binding.account,
    };
  }
  private scope(): ExecutionScope {
    assertWriteAccess(this.binding.account);
    this.#agent?.assert();
    if (!this.#agent) throw new Error('SESSION_UNAVAILABLE');
    return { ...this.masterScope(), signer: this.#agent.address };
  }
  async enableSession() {
    assertWriteAccess(this.binding.account);
    return this.lock(async () => {
      if (
        (await this.journal.work(this.binding.account)).some(
          (w) =>
            w.state === 'queued' ||
            (['checking', 'sending'].includes(w.state) && w.activeUntil > Date.now()),
        )
      )
        throw new Error('ACTION_IN_PROGRESS');
      this.exchange.warmup();
      if (this.#pendingApproval) {
        await this.confirmSession();
        return;
      }
      this.#agent?.destroy();
      this.#agent = new SessionAgent(this.binding);
      await this.executionPermit(false, Date.now() + 15_000, this.abort.signal);
      const nonce = await this.journal.reserveNonce(this.masterScope());
      this.assert();
      const signed = await this.#signer.approveSession(this.#agent.approval(nonce));
      this.assert();
      this.#pendingApproval = true;
      try {
        const result = await this.exchange.send(signed.consume(), this.abort.signal);
        this.assert();
        if (
          z.looseObject({ status: z.literal('err'), response: z.string() }).safeParse(result)
            .success
        ) {
          this.#pendingApproval = false;
          this.#agent.destroy();
          throw new Error('SESSION_APPROVAL_REJECTED');
        }
        await this.confirmSession();
      } catch (error) {
        if (this.#pendingApproval) throw new Error('AUTHORIZATION_UNKNOWN', { cause: error });
        throw error;
      }
    });
  }
  private async confirmSession(
    signal = this.abort.signal,
    batch?: ReadBatch,
    priority: RequestPriority = 'normal',
  ) {
    this.assert();
    const agent = this.#agent;
    if (!agent) throw new Error('SESSION_UNAVAILABLE');
    const read = () =>
      this.account.request(
        { type: 'extraAgents', user: this.binding.account },
        signal,
        priority,
        batch?.onRateWait,
      );
    const list = agentsSchema.parse((await (batch ? batch.run(read) : read())).data);
    signal.throwIfAborted();
    this.assert();
    const row = list.find(
      (a) =>
        a.address.toLowerCase() === agent.address &&
        (a.name === SESSION_NAME || a.name.startsWith(SESSION_NAME + ' valid_until ')),
    );
    if (
      !row ||
      row.validUntil === null ||
      row.validUntil < Date.now() + 1000 ||
      Math.abs(row.validUntil - agent.expiresAt) > 1000
    ) {
      if (!this.#pendingApproval) {
        agent.destroy();
        throw new Error('SESSION_REVOKED');
      }
      throw new Error('AUTHORIZATION_UNKNOWN');
    }
    agent.confirmApproval();
    this.#pendingApproval = false;
  }
  async recentFills(automatic = false) {
    this.assert();
    const response = await this.account.request(
      { type: 'userFills', user: this.binding.account, aggregateByTime: false },
      this.abort.signal,
      automatic ? 'background' : 'normal',
    );
    this.assert();
    return { ...decodeRecentFills(response.data), receivedAt: response.receivedAtMs };
  }
  async recentOrders() {
    this.assert();
    const response = await this.account.request(
      { type: 'historicalOrders', user: this.binding.account },
      this.abort.signal,
    );
    this.assert();
    return { ...decodeHistoricalOrders(response.data), receivedAt: response.receivedAtMs };
  }
  async dashboard(coin: string, externalSignal?: AbortSignal, automatic = false) {
    this.assert();
    const old = this.#dashboardFlight;
    if (automatic && old?.coin === coin && old.epoch === this.#activityEpoch)
      return awaitSharedRead(old.value, externalSignal);
    // Initial UI and stream setup can request the same display simultaneously.
    // Share only an in-flight display read, never completed financial facts used for execution.
    const flight = {
      coin,
      epoch: this.#activityEpoch,
      value: this.readDashboard(coin, undefined, automatic),
    };
    this.#dashboardFlight = flight;
    void flight.value
      .then((value) => {
        if (
          flight.epoch === this.#activityEpoch &&
          value.receivedAt >= (this.#lastDashboard?.receivedAt ?? 0)
        )
          this.#lastDashboard = value;
      })
      .finally(() => {
        if (this.#dashboardFlight === flight) this.#dashboardFlight = null;
      })
      .catch(() => undefined);
    return awaitSharedRead(flight.value, externalSignal);
  }
  requestSync() {
    // Receipts/reports already paint immediately. Do not defeat the stream's read coalescing.
    this.#live?.refresh();
  }
  requestOrderSync(oid: number) {
    this.#live?.refreshOrder(oid);
  }
  private async readDashboard(coin: string, externalSignal?: AbortSignal, automatic = false) {
    this.assert();
    const signal = externalSignal
      ? AbortSignal.any([this.abort.signal, externalSignal])
      : this.abort.signal;
    // Display-only metadata cache, independent of the bounded execution instrument cache.
    const registry =
      automatic && this.#dashboardRegistry && Date.now() - this.#dashboardRegistry.at < 60_000
        ? this.#dashboardRegistry.value
        : await this.reader.loadRegistry(signal, undefined, automatic ? 'background' : 'normal');
    signal.throwIfAborted();
    if (registry !== this.#dashboardRegistry?.value)
      this.#dashboardRegistry = { value: registry, at: Date.now() };
    const market = registry.resolve({
      network: EXECUTION_PROFILE.network,
      dex: coin.includes(':') ? 'xyz' : '',
      coin,
    });
    const user = this.binding.account,
      dex = market.reference.key.dex;
    const [orders, clearing, book, mode, spot] = await Promise.allSettled([
      this.account.request(
        { type: 'frontendOpenOrders', user, dex },
        signal,
        automatic ? 'background' : 'normal',
      ),
      this.account.request(
        { type: 'clearinghouseState', user, dex },
        signal,
        automatic ? 'background' : 'normal',
      ),
      this.reader.readBook(registry, market.reference, signal, automatic ? 'background' : 'normal'),
      this.account.request(
        { type: 'userAbstraction', user },
        signal,
        automatic ? 'background' : 'normal',
      ),
      this.account.request(
        { type: 'spotClearinghouseState', user },
        signal,
        automatic ? 'background' : 'normal',
      ),
    ]);
    signal.throwIfAborted();
    this.assert();
    const rateDeferred = [orders, clearing, book, mode, spot].find(
      (r) =>
        r.status === 'rejected' &&
        r.reason instanceof Error &&
        r.reason.message === 'RATE_LIMIT_WAIT',
    );
    if (automatic && rateDeferred?.status === 'rejected') throw rateDeferred.reason;
    let funding: TradingFunds | null = null;
    let fundingError: string | null = null;
    try {
      if (mode.status !== 'fulfilled') throw new Error('BALANCE_UNVERIFIED');
      funding = readTradingFunds(
        mode.value.data,
        clearing.status === 'fulfilled' ? clearing.value.data : null,
        spot.status === 'fulfilled' ? spot.value.data : null,
        market.collateral,
      );
    } catch (error) {
      fundingError =
        error instanceof Error && error.message === 'ACCOUNT_MODE_UNVERIFIED'
          ? 'ACCOUNT_MODE_UNVERIFIED'
          : 'BALANCE_UNVERIFIED';
    }
    if (funding && orders.status === 'fulfilled') {
      const fundsAt = Math.min(
        ...[mode, clearing, spot, orders].flatMap((r) =>
          r.status === 'fulfilled' ? [r.value.startedAtMs] : [],
        ),
      );
      const pool = funding.mode === 'unified' ? 'unified:USDC' : `standard:${dex}:USDC`;
      await this.journal.reconcileFunds(
        user,
        pool,
        dex,
        fundsAt,
        ordersSchema.parse(orders.value.data).map((o) => o.oid),
      );
      void this.queue.publish();
    }
    return {
      market,
      funding,
      fundingError,
      orders: orders.status === 'fulfilled' ? ordersSchema.parse(orders.value.data) : null,
      clearing: clearing.status === 'fulfilled' ? clearingSchema.parse(clearing.value.data) : null,
      book: book.status === 'fulfilled' ? book.value : null,
      journals: await this.journal.all(user),
      receivedAt: Math.min(
        Date.now(),
        ...[orders, clearing, book, mode, spot].flatMap((r) =>
          r.status === 'fulfilled' && 'startedAtMs' in r.value ? [r.value.startedAtMs] : [],
        ),
      ),
      ordersReceivedAt: orders.status === 'fulfilled' ? orders.value.startedAtMs : 0,
    };
  }
  async preview(
    coin: string,
    draft: DraftInput,
    externalSignal?: AbortSignal,
    batch?: ReadBatch,
    workId?: string,
    waiting?: (retryAfterMs: number) => void,
  ) {
    this.assert();
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.abort.signal,
      controller.signal,
      ...(externalSignal ? [externalSignal] : []),
    ]);
    try {
      const key = coin + ':' + String(draft.reduceOnly);
      const cached = this.#previewFacts;
      const epoch = this.#factsEpoch;
      // Opening risk uses fresh balances/position plus the atomic local reservations.
      // The full resting list is only needed for reduce-only conflicts or to hand an
      // unconfirmed local reservation over to exchange-account occupancy.
      const includeOpenOrders =
        !!EXECUTION_PROFILE.trial ||
        draft.reduceOnly ||
        (await this.journal.work(this.binding.account)).some(
          (w) => w.state === 'settling' && !w.terminal,
        );
      // Review-only reuse, scoped to this wallet/service and market. Keep original source times.
      // executeSubmit always supplies its own batch and therefore always rereads financial facts.
      let facts =
        !batch && cached?.key === key && Date.now() >= cached.at && Date.now() - cached.at < 12_000
          ? cached.facts
          : await readTradeFacts(
              this.binding,
              coin,
              draft,
              this.reader,
              signal,
              batch ?? new ReadBatch(signal, 8, waiting),
              includeOpenOrders,
            );
      if (EXECUTION_PROFILE.trial && cached && facts === cached.facts) {
        // A newer order can enter or fill while these bounded review-only financial
        // facts remain usable. Refresh only the order list; final risk reads are fresh.
        const orders = await this.account.request(
          {
            type: 'frontendOpenOrders',
            user: this.binding.account,
            dex: facts.market.reference.key.dex,
          },
          signal,
          'normal',
          waiting,
        );
        facts = { ...facts, rows: [...facts.rows.slice(0, 5), orders] };
      }
      const result = await previewTrade(
        this.binding,
        facts.registry,
        facts.market,
        draft,
        this.reader,
        signal,
        facts,
      );
      if (EXECUTION_PROFILE.trial) {
        assertTrialCapacity(
          await this.journal.work(this.binding.account),
          result.notional,
          this.binding.account,
          workId,
        );
        await this.journal.checkTrialResting(
          this.binding.account,
          ordersSchema.parse(facts.rows[5]?.data),
        );
      }
      await this.journal.reconcileFunds(
        this.binding.account,
        result.fundingPool,
        result.market.reference.key.dex,
        result.fundsAt,
        // With no order-list observation, only verified terminal reservations can release.
        facts.rows[5] ? ordersSchema.parse(facts.rows[5].data).map((o) => o.oid) : [],
      );
      const budget = await this.journal.budget(
        this.binding.account,
        result.fundingPool,
        result.funds,
        result.fundsAt,
        workId,
      );
      signal.throwIfAborted();
      this.assert();
      if (!draft.reduceOnly && compareExact(result.fundsRequired, budget.available) > 0)
        throw new Error('FUNDS_RESERVED');
      const at = Math.min(
        ...facts.rows.map((r) => r.startedAtMs),
        facts.book?.receivedAtMs ?? Infinity,
      );
      if (epoch === this.#factsEpoch && at >= (this.#previewFacts?.at ?? 0))
        this.#previewFacts = { key, at, facts };
      // The execution preflight already read the same account/display facts. Hand those
      // source-timestamped facts to the display coordinator instead of immediately reading
      // all of them again after the receipt. This snapshot is never used to execute a write.
      if (at > (this.#lastDashboard?.receivedAt ?? 0)) {
        this.#lastDashboard = {
          market: facts.market,
          funding: readTradingFunds(
            facts.rows[0]!.data,
            facts.rows[1]!.data,
            facts.rows[4]!.data,
            facts.market.collateral,
          ),
          fundingError: null,
          orders: facts.rows[5]
            ? ordersSchema.parse(facts.rows[5].data)
            : this.#lastDashboard?.market.reference.key.coin === coin
              ? this.#lastDashboard.orders
              : null,
          ordersReceivedAt: facts.rows[5]
            ? facts.rows[5].startedAtMs
            : this.#lastDashboard?.market.reference.key.coin === coin
              ? this.#lastDashboard.ordersReceivedAt
              : 0,
          clearing: clearingSchema.parse(facts.rows[1]!.data),
          book: facts.book ? { ...facts.book, key: testnetCacheKey(facts.market.reference) } : null,
          journals: await this.journal.all(this.binding.account),
          receivedAt: at,
        };
      }
      return Object.freeze({ ...result, reservedFunds: budget.reserved });
    } catch (error) {
      this.invalidatePreviewFacts();
      if (
        error instanceof Error &&
        ['PREVIEW_CHANGED', 'XYZ_RULES_UNVERIFIED', 'MARKET_DELISTED'].includes(error.message)
      )
        this.reader.invalidateTradingRegistry();
      throw error;
    } finally {
      controller.abort();
    }
  }
  submit(preview: TradingPreview, observe?: OperationObserver, id = crypto.randomUUID()) {
    const existing = this.#submitted.get(preview);
    if (existing) return existing;
    this.assert();
    const scope = this.scope();
    assertOpeningAccess(preview.market.reference.key.coin, preview.draft.reduceOnly);
    const confirmed = Object.freeze({ ...preview, draft: Object.freeze({ ...preview.draft }) });
    const work = workSchema.parse({
      id,
      owner: this.queue.owner,
      scope,
      kind: preview.draft.reduceOnly ? 'reduce' : 'order',
      coin: preview.market.reference.key.coin,
      pool: preview.fundingPool,
      trial: EXECUTION_PROFILE.trial
        ? { run: EXECUTION_PROFILE.trial.id, notional: preview.notional }
        : undefined,
      amount: preview.draft.reduceOnly ? '0' : preview.fundsRequired,
      state: 'queued',
      createdAt: Date.now(),
      expiresAt: Math.min(
        preview.expiresAt,
        this.#agent!.expiresAt,
        EXECUTION_PROFILE.trial?.endsAt ?? Infinity,
      ),
    });
    this.#recoveryAbort?.abort();
    this.#activityEpoch++;
    this.#dashboardRegistry = null;
    const result = this.queue.enqueue(
      work,
      preview.funds,
      preview.fundsAt,
      (signal) => this.executeSubmit(confirmed, observe, id, signal),
      observe,
    );
    this.#submitted.set(preview, result);
    return result;
  }
  private async executeSubmit(
    preview: TradingPreview,
    observe: OperationObserver | undefined,
    workId: string,
    queueSignal: AbortSignal,
  ) {
    assertWriteAccess(this.binding.account);
    assertOpeningAccess(preview.market.reference.key.coin, preview.draft.reduceOnly);
    const operationSignal = AbortSignal.any([this.abort.signal, queueSignal]);
    operationSignal.throwIfAborted();
    operationProgress(observe, 'checking');
    await this.checkWallet(operationSignal);
    const scope = this.scope();
    if (
      Date.now() >= preview.expiresAt ||
      preview.account !== this.binding.account ||
      preview.walletId !== this.binding.walletId
    )
      throw new Error('PREVIEW_EXPIRED');
    await this.executionPermit(false, preview.expiresAt, operationSignal, observe);
    const histories = await this.journal.all(this.binding.account);
    const reservations = await this.journal.work(this.binding.account);
    const covered = new Set(
      reservations.filter((w) => w.state !== 'released' && w.intentId).map((w) => w.intentId),
    );
    if (
      histories.some((j) =>
        j.intents.some(
          (i) =>
            blocksNewOrder(i) &&
            !covered.has(i.clientIntentId) &&
            (!preview.draft.reduceOnly || i.seed.draft.reduceOnly),
        ),
      )
    )
      throw new Error('UNRESOLVED_INTENT');
    const reads = new AbortController();
    const signal = AbortSignal.any([operationSignal, reads.signal]);
    const batch = new ReadBatch(signal, 8, (delay) =>
      operationProgress(observe, delay > 0 ? 'throttled' : 'checking'),
    );
    let fresh: TradingPreview;
    try {
      [, fresh] = await Promise.all([
        this.confirmSession(signal, batch),
        this.preview(
          preview.market.reference.key.coin,
          {
            side: preview.draft.side,
            price: preview.draft.price,
            quantity: preview.draft.quantity,
            reduceOnly: preview.draft.reduceOnly,
          },
          signal,
          batch,
          workId,
        ),
      ]);
    } finally {
      reads.abort();
    }
    if (
      testnetCacheKey(fresh.market.reference) !== testnetCacheKey(preview.market.reference) ||
      fresh.positionSize !== preview.positionSize ||
      fresh.mode !== preview.mode ||
      fresh.marginType !== preview.marginType ||
      fresh.leverage !== preview.leverage
    )
      throw new Error('PREVIEW_CHANGED');
    if (Date.now() >= preview.expiresAt) throw new Error('PREVIEW_EXPIRED');
    const intent = await this.journal.prepareReserved(
      {
        scope,
        walletId: this.binding.walletId,
        reference: fresh.market.reference,
        draft: fresh.draft,
      },
      workId,
      fresh.draft.reduceOnly ? '0' : fresh.fundsRequired,
      fresh.funds,
      fresh.fundsAt,
    );
    const identity = { clientIntentId: intent.clientIntentId, cloid: intent.cloid };
    operationProgress(observe, 'prepared', identity);
    let dispatched = false,
      networkStarted = false;
    try {
      this.assert();
      const action = {
        type: 'order',
        orders: [
          {
            a: fresh.market.reference.assetId,
            b: fresh.draft.side === 'buy',
            p: fresh.draft.price,
            s: fresh.draft.quantity,
            r: fresh.draft.reduceOnly,
            t: { limit: { tif: 'Gtc' } },
            c: intent.cloid,
          },
        ],
        grouping: 'na',
      };
      operationProgress(observe, 'signing', identity);
      const envelope = await this.#agent!.sign(
        action,
        intent.nonce,
        Math.min(
          Date.now() + 60_000,
          this.#agent!.expiresAt,
          EXECUTION_PROFILE.trial?.endsAt ?? Infinity,
        ),
      );
      this.assert();
      operationSignal.throwIfAborted();
      if (Date.now() >= fresh.expiresAt || Date.now() >= preview.expiresAt)
        throw new Error('PREVIEW_EXPIRED');
      await this.journal.markDispatch(scope, intent.clientIntentId);
      dispatched = true;
      this.assert();
      this.#agent!.assert();
      await this.checkWallet(operationSignal);
      operationSignal.throwIfAborted();
      const deadline = await this.journal.dispatchDeadline(scope.account, workId);
      operationSignal.throwIfAborted();
      this.#agent!.assert();
      if (Date.now() >= Math.min(preview.expiresAt, deadline)) throw new Error('QUEUE_EXPIRED');
      operationProgress(observe, 'sending', identity);
      const response = await this.exchange.send(envelope, operationSignal, () => {
        networkStarted = true;
      });
      operationProgress(observe, 'receipt', identity);
      // The persisted account scope remains valid even if the UI disconnects after sending.
      const result = await this.journal.recordResponse(scope, intent.clientIntentId, response);
      if (EXECUTION_PROFILE.trial && result.phase === 'unknown')
        await this.journal.pauseTrial(scope.account, workId);
      if (['filled', 'partially_filled'].includes(result.phase)) {
        this.invalidatePreviewFacts();
        this.#financialInvalidatedAt = Date.now();
        if (result.oid !== null) this.requestOrderSync(result.oid);
      }
      if (result.phase === 'rejected') {
        this.invalidatePreviewFacts();
        this.reader.invalidateTradingRegistry();
      }
      return result;
    } catch (error) {
      this.invalidatePreviewFacts();
      if (!dispatched) await this.journal.abandon(scope, intent.clientIntentId);
      else if (!networkStarted)
        await this.journal.abandonBeforeTransport(scope, intent.clientIntentId);
      if (networkStarted) {
        if (EXECUTION_PROFILE.trial) await this.journal.pauseTrial(scope.account, workId);
        throw new Error('ORDER_RESULT_UNKNOWN', { cause: error });
      }
      throw error;
    }
  }

  /** Read one account/market snapshot for the entire cohort. Never net opposite-side risk. */
  async previewBatch(
    coin: string,
    drafts: DraftInput[],
    externalSignal?: AbortSignal,
    freshReads?: ReadBatch,
    except?: string,
  ): Promise<BatchPreview> {
    this.assert();
    if (EXECUTION_PROFILE.trial) throw new Error('TRIAL_SINGLE_ONLY');
    if (
      drafts.length < 2 ||
      drafts.length > EXECUTION_PROFILE.maxBatchOrders ||
      drafts.some((d) => d.reduceOnly)
    )
      throw new Error('BATCH_SIZE');
    const signal = AbortSignal.any([
      this.abort.signal,
      ...(externalSignal ? [externalSignal] : []),
    ]);
    const reads = freshReads ?? new ReadBatch(signal, 8);
    const facts = await readTradeFacts(
      this.binding,
      coin,
      drafts[0]!,
      this.reader,
      signal,
      reads,
      (await this.journal.work(this.binding.account)).some(
        (w) => w.state === 'settling' && !w.terminal,
      ),
    );
    const rows: TradingPreview[] = [];
    for (const [index, draft] of drafts.entries()) {
      try {
        rows.push(
          await previewTrade(
            this.binding,
            facts.registry,
            facts.market,
            draft,
            this.reader,
            signal,
            facts,
          ),
        );
      } catch (error) {
        throw new Error(
          `BATCH_ROW_${index + 1}:${error instanceof Error ? error.message : 'INVALID_ORDER'}`,
          { cause: error },
        );
      }
    }
    assertBatchOpeningLimits(rows.map((r) => r.draft));
    const first = rows[0]!;
    await this.journal.reconcileFunds(
      this.binding.account,
      first.fundingPool,
      first.market.reference.key.dex,
      first.fundsAt,
      facts.rows[5] ? ordersSchema.parse(facts.rows[5].data).map((o) => o.oid) : [],
    );
    const budget = await this.journal.budget(
      this.binding.account,
      first.fundingPool,
      first.funds,
      first.fundsAt,
      except,
    );
    const fundsRequired = rows.reduce((sum, r) => addExact(sum, r.fundsRequired), '0');
    if (compareExact(fundsRequired, budget.available) > 0) throw new Error('FUNDS_RESERVED');
    signal.throwIfAborted();
    this.assert();
    const result = immutable({
      id: crypto.randomUUID(),
      coin,
      rows,
      fundsRequired,
      notional: rows.reduce((sum, r) => addExact(sum, r.notional), '0'),
      expiresAt: Math.min(...rows.map((r) => r.expiresAt)),
    });
    this.#batchReviews.add(result);
    return result;
  }
  submitBatch(preview: BatchPreview, observe?: OperationObserver): Promise<BatchResult> {
    const existing = this.#batchSubmitted.get(preview);
    if (existing) return existing;
    this.assert();
    if (!this.#batchReviews.has(preview)) throw new Error('PREVIEW_CHANGED');
    assertOpeningAccess(preview.coin, false);
    assertBatchOpeningLimits(preview.rows.map((r) => r.draft));
    const scope = this.scope(),
      first = preview.rows[0]!,
      now = Date.now();
    const members = preview.rows.map((r, index) =>
      workSchema.parse({
        id: crypto.randomUUID(),
        owner: this.queue.owner,
        scope,
        batch: { id: preview.id, index, count: preview.rows.length },
        kind: 'order',
        coin: preview.coin,
        pool: r.fundingPool,
        amount: r.fundsRequired,
        state: 'queued',
        createdAt: now,
        expiresAt: Math.min(preview.expiresAt, this.#agent!.expiresAt),
      }),
    );
    this.#recoveryAbort?.abort();
    this.#activityEpoch++;
    this.#dashboardRegistry = null;
    const result = this.queue.enqueue(
      members[0]!,
      first.funds,
      first.fundsAt,
      (signal) => this.executeBatch('order', preview.coin, preview, [], members, signal, observe),
      observe,
      members,
    );
    this.#batchSubmitted.set(preview, result);
    return result;
  }
  cancelBatch(coin: string, oids: number[], observe?: OperationObserver): Promise<BatchResult> {
    this.assert();
    if (
      oids.length < 2 ||
      oids.length > 100 ||
      new Set(oids).size !== oids.length ||
      oids.some((o) => !Number.isSafeInteger(o) || o < 0)
    )
      throw new Error('BATCH_SIZE');
    const scope = this.scope(),
      now = Date.now(),
      id = crypto.randomUUID();
    const members = oids.map((oid, index) =>
      workSchema.parse({
        id: crypto.randomUUID(),
        owner: this.queue.owner,
        scope,
        batch: { id, index, count: oids.length },
        kind: 'cancel',
        coin,
        trial: EXECUTION_PROFILE.trial
          ? { run: EXECUTION_PROFILE.trial.id, notional: '0' }
          : undefined,
        pool: 'cancel',
        amount: '0',
        oid,
        state: 'queued',
        createdAt: now,
        expiresAt: Math.min(now + 60_000, this.#agent!.expiresAt),
      }),
    );
    this.#recoveryAbort?.abort();
    this.#activityEpoch++;
    this.#dashboardRegistry = null;
    return this.queue.enqueue(
      members[0]!,
      '0',
      now,
      (signal) => this.executeBatch('cancel', coin, null, [...oids], members, signal, observe),
      observe,
      members,
    );
  }
  private async executeBatch(
    kind: 'order' | 'cancel',
    coin: string,
    preview: BatchPreview | null,
    oids: number[],
    members: ReturnType<typeof workSchema.parse>[],
    queueSignal: AbortSignal,
    observe?: OperationObserver,
  ): Promise<BatchResult> {
    const signal = AbortSignal.any([this.abort.signal, queueSignal]),
      first = members[0]!,
      batchId = first.batch!.id;
    signal.throwIfAborted();
    assertWriteAccess(this.binding.account);
    if (kind === 'order' && preview) {
      assertOpeningAccess(coin, false);
      assertBatchOpeningLimits(preview.rows.map((r) => r.draft));
    }
    await this.checkWallet(signal);
    const scope = this.scope();
    if (scope.signer !== first.scope.signer) throw new Error('SIGNING_CONTEXT_CHANGED');
    await this.executionPermit(kind === 'cancel', first.expiresAt, signal, observe, members.length);
    const reads = new ReadBatch(signal, 8, (delay) =>
      operationProgress(observe, delay > 0 ? 'throttled' : 'checking'),
    );
    let intents: PendingIntent[] = [],
      cancels: CancelRecord[] = [];
    if (preview) {
      if (
        Date.now() >= preview.expiresAt ||
        preview.rows.some(
          (r) => r.account !== scope.account || r.walletId !== this.binding.walletId,
        )
      )
        throw new Error('PREVIEW_EXPIRED');
      const histories = await this.journal.all(scope.account),
        work = await this.journal.work(scope.account);
      const covered = new Set(work.filter((w) => w.state !== 'released').map((w) => w.intentId));
      if (
        histories.some((j) =>
          j.intents.some((i) => blocksNewOrder(i) && !covered.has(i.clientIntentId)),
        )
      )
        throw new Error('UNRESOLVED_INTENT');
      const [, fresh] = await Promise.all([
        this.confirmSession(signal, reads),
        this.previewBatch(
          coin,
          preview.rows.map((r) => ({
            side: r.draft.side,
            price: r.draft.price,
            quantity: r.draft.quantity,
            reduceOnly: false,
          })),
          signal,
          reads,
          batchId,
        ),
      ]);
      for (const [index, r] of fresh.rows.entries()) {
        const old = preview.rows[index]!;
        if (
          testnetCacheKey(r.market.reference) !== testnetCacheKey(old.market.reference) ||
          r.positionSize !== old.positionSize ||
          r.mode !== old.mode ||
          r.marginType !== old.marginType ||
          r.leverage !== old.leverage
        )
          throw new Error('PREVIEW_CHANGED');
      }
      intents = await this.journal.prepareBatchReserved(
        fresh.rows.map((r) => ({
          scope,
          walletId: this.binding.walletId,
          reference: r.market.reference,
          draft: r.draft,
        })),
        members.map((w) => w.id),
        fresh.rows.map((r) => r.fundsRequired),
        fresh.rows[0]!.funds,
        fresh.rows[0]!.fundsAt,
      );
    } else {
      const [, registry, response] = await Promise.all([
        this.confirmSession(signal, reads, 'cancel'),
        this.reader.loadTradingRegistry(signal, reads, 'cancel'),
        reads.run(() =>
          new TestnetRecoveryTransport(scope, 'cancel').request(
            {
              type: 'frontendOpenOrders',
              user: scope.account,
              dex: coin.includes(':') ? 'xyz' : '',
            },
            signal,
            'cancel',
          ),
        ),
      ]);
      const open = ordersSchema.parse(response.data);
      if (oids.some((oid) => !open.some((o) => o.oid === oid && o.coin === coin)))
        throw new Error('ORDER_NOT_OPEN');
      const histories = await this.journal.all(scope.account);
      if (
        histories.some((j) =>
          j.cancels.some((c) => oids.includes(c.oid) && ['prepared', 'unknown'].includes(c.phase)),
        )
      )
        throw new Error('CANCEL_UNRESOLVED');
      const market = registry.resolve({
        network: EXECUTION_PROFILE.network,
        dex: coin.includes(':') ? 'xyz' : '',
        coin,
      });
      cancels = await this.journal.prepareBatchCancel(
        scope,
        market.reference,
        oids,
        members.map((w) => w.id),
      );
    }
    const children =
      kind === 'order'
        ? intents.map((i) => ({ clientIntentId: i.clientIntentId, cloid: i.cloid }))
        : cancels.map((c) => ({ oid: c.oid }));
    operationProgress(observe, 'prepared', { children });
    let dispatched = false,
      networkStarted = false;
    try {
      const action =
        kind === 'order'
          ? {
              type: 'order',
              grouping: 'na',
              orders: intents.map((i) => ({
                a: i.seed.reference.assetId,
                b: i.seed.draft.side === 'buy',
                p: i.seed.draft.price,
                s: i.seed.draft.quantity,
                r: false,
                t: { limit: { tif: 'Gtc' } },
                c: i.cloid,
              })),
            }
          : { type: 'cancel', cancels: cancels.map((c) => ({ a: c.reference.assetId, o: c.oid })) };
      operationProgress(observe, 'signing', { children });
      const envelope = await this.#agent!.sign(
        action,
        (intents[0] ?? cancels[0])!.nonce,
        Math.min(Date.now() + 60_000, this.#agent!.expiresAt),
      );
      this.assert();
      signal.throwIfAborted();
      if (Date.now() >= first.expiresAt) throw new Error('PREVIEW_EXPIRED');
      await this.journal.batchDispatch(scope, batchId);
      dispatched = true;
      await this.checkWallet(signal);
      this.#agent!.assert();
      signal.throwIfAborted();
      const deadline = await this.journal.dispatchDeadline(scope.account, first.id);
      signal.throwIfAborted();
      this.#agent!.assert();
      if (Date.now() >= deadline) throw new Error('QUEUE_EXPIRED');
      operationProgress(observe, 'sending', { children });
      const raw = await this.exchange.send(envelope, signal, () => {
        networkStarted = true;
      });
      operationProgress(observe, 'receipt', { children });
      if (EXECUTION_PROFILE.trial && kind === 'cancel') {
        const receipt = decodeExecutionResponse(raw, 'cancel', members.length);
        if (receipt.kind !== 'items' && receipt.kind !== 'protocol_rejected')
          await this.journal.pauseTrial(scope.account, batchId);
      }
      const results = await this.journal.batchResponse(scope, batchId, kind, raw);
      this.invalidatePreviewFacts();
      this.#financialInvalidatedAt = Date.now();
      if (kind === 'cancel') {
        for (const oid of oids) this.requestOrderSync(oid);
      } else this.requestSync();
      return {
        scope,
        batchId,
        intents: kind === 'order' ? (results as PendingIntent[]) : [],
        cancels: kind === 'cancel' ? (results as CancelRecord[]) : [],
      };
    } catch (error) {
      this.invalidatePreviewFacts();
      if (!networkStarted) await this.journal.batchDispatch(scope, batchId, true, dispatched);
      else if (kind === 'cancel') {
        for (const oid of oids) this.requestOrderSync(oid);
      } else this.requestSync();
      if (networkStarted) {
        if (EXECUTION_PROFILE.trial) await this.journal.pauseTrial(scope.account, batchId);
        try {
          return { scope, batchId, ...(await this.journal.batchRecords(scope, batchId)) };
        } catch (storageError) {
          // Storage becoming unavailable after send cannot prove non-submission.
          throw new Error(kind === 'order' ? 'ORDER_RESULT_UNKNOWN' : 'CANCEL_RESULT_UNKNOWN', {
            cause: storageError,
          });
        }
      }
      throw error;
    }
  }
  cancel(coin: string, oid: number, observe?: OperationObserver, id = crypto.randomUUID()) {
    // Canceling an unfilled order cannot increase exposure. Retain bounded review facts;
    // journal reservations remain conservative and actual submission always reads fresh facts.
    this.assert();
    const scope = this.scope();
    const now = Date.now();
    const work = workSchema.parse({
      id,
      owner: this.queue.owner,
      scope,
      kind: 'cancel',
      coin,
      trial: EXECUTION_PROFILE.trial
        ? { run: EXECUTION_PROFILE.trial.id, notional: '0' }
        : undefined,
      pool: 'cancel',
      amount: '0',
      oid,
      state: 'queued',
      createdAt: now,
      expiresAt: Math.min(now + 60_000, this.#agent!.expiresAt),
    });
    this.#recoveryAbort?.abort();
    this.#activityEpoch++;
    this.#dashboardRegistry = null;
    return this.queue.enqueue(
      work,
      '0',
      now,
      (signal) => this.executeCancel(coin, oid, observe, id, signal, work.expiresAt),
      observe,
    );
  }
  private async executeCancel(
    coin: string,
    oid: number,
    observe: OperationObserver | undefined,
    workId: string,
    queueSignal: AbortSignal,
    expiresAt: number,
  ) {
    assertWriteAccess(this.binding.account);
    const operationSignal = AbortSignal.any([this.abort.signal, queueSignal]);
    operationSignal.throwIfAborted();
    operationProgress(observe, 'checking', { oid });
    await this.executionPermit(true, expiresAt, operationSignal, observe);
    await this.checkWallet(operationSignal);
    const scope = this.scope();
    const reads = new AbortController();
    const signal = AbortSignal.any([operationSignal, reads.signal]);
    const batch = new ReadBatch(signal);
    let registry: Awaited<ReturnType<TestnetPublicReader['loadRegistry']>>;
    try {
      const [, current, response] = await Promise.all([
        this.confirmSession(signal, batch, 'cancel'),
        this.reader.loadTradingRegistry(signal, batch, 'cancel'),
        batch.run(() =>
          new TestnetRecoveryTransport(scope, 'cancel').request(
            { type: 'orderStatus', user: scope.account, oid },
            signal,
            'cancel',
          ),
        ),
      ]);
      registry = current;
      const status = orderStatusResponseSchema.parse(response.data);
      if (
        status.status !== 'order' ||
        status.order.status !== 'open' ||
        status.order.order.oid !== oid ||
        status.order.order.coin !== coin ||
        status.order.statusTimestamp > Date.now() ||
        status.order.statusTimestamp < status.order.order.timestamp
      )
        throw new Error('ORDER_NOT_OPEN');
    } finally {
      reads.abort();
    }
    this.assert();
    const market = registry.resolve({
      network: EXECUTION_PROFILE.network,
      dex: coin.includes(':') ? 'xyz' : '',
      coin,
    });
    const histories = await this.journal.all(this.binding.account);
    if (
      histories.some((j) =>
        j.cancels.some(
          (c) =>
            c.oid === oid &&
            c.reference.key.coin === coin &&
            ['prepared', 'unknown'].includes(c.phase),
        ),
      )
    )
      throw new Error('CANCEL_UNRESOLVED');
    const record = await this.journal.prepareCancel(
      scope,
      market.reference,
      oid,
      Date.now(),
      workId,
    );
    operationProgress(observe, 'prepared', { oid });
    let sent = false,
      networkStarted = false;
    try {
      operationProgress(observe, 'signing', { oid });
      const envelope = await this.#agent!.sign(
        { type: 'cancel', cancels: [{ a: market.reference.assetId, o: oid }] },
        record.nonce,
        Math.min(Date.now() + 60_000, this.#agent!.expiresAt),
      );
      this.assert();
      operationSignal.throwIfAborted();
      const pending = await this.journal.updateCancel(
        scope,
        record.id,
        'unknown',
        'CANCEL_RESULT_UNKNOWN',
      );
      sent = true;
      this.#agent!.assert();
      await this.checkWallet(operationSignal);
      operationSignal.throwIfAborted();
      const deadline = await this.journal.dispatchDeadline(scope.account, workId);
      operationSignal.throwIfAborted();
      this.#agent!.assert();
      if (Date.now() >= deadline) throw new Error('QUEUE_EXPIRED');
      operationProgress(observe, 'sending', { oid });
      const raw = await this.exchange.send(envelope, operationSignal, () => {
        networkStarted = true;
      });
      operationProgress(observe, 'receipt', { oid });
      const result = decodeExecutionResponse(raw, 'cancel');
      if (
        result.kind === 'protocol_rejected' ||
        (result.kind === 'items' &&
          typeof result.items[0] === 'object' &&
          'error' in result.items[0]!)
      ) {
        return {
          scope,
          record: await this.journal.updateCancel(scope, record.id, 'rejected', 'CANCEL_REJECTED'),
          acknowledgement: 'rejected' as const,
        };
      }
      if (EXECUTION_PROFILE.trial && !(result.kind === 'items' && result.items[0] === 'success'))
        await this.journal.pauseTrial(scope.account, workId);
      // An accepted request is not a terminal order state: a fill can win the race.
      // Targeted verification runs outside the write lock and never resends the write.
      return {
        scope,
        record: pending,
        acknowledgement:
          result.kind === 'items' && result.items[0] === 'success'
            ? ('accepted' as const)
            : ('unknown' as const),
      };
    } catch (error) {
      if (!sent || !networkStarted)
        await this.journal.updateCancel(scope, record.id, 'abandoned', 'LOCAL_ONLY_ABANDONED');
      if (networkStarted) {
        if (EXECUTION_PROFILE.trial) await this.journal.pauseTrial(scope.account, workId);
        throw new Error('CANCEL_RESULT_UNKNOWN', { cause: error });
      }
      throw error;
    }
  }
  async recoverCancel(scope: ExecutionScope, id: string, signal = this.abort.signal) {
    signal.throwIfAborted();
    if (scope.account !== this.binding.account) throw new Error('ACCOUNT_SCOPE_MISMATCH');
    const record = await this.journal.cancelRecord(scope, id);
    if (!record) throw new Error('CANCEL_NOT_FOUND');
    if (['canceled', 'filled', 'rejected', 'abandoned'].includes(record.phase)) return record;
    if (record.phase === 'prepared')
      return this.journal.updateCancel(scope, id, 'abandoned', 'LOCAL_ONLY_ABANDONED');
    const response = await new TestnetRecoveryTransport(scope).request(
      { type: 'orderStatus', user: scope.account, oid: record.oid },
      signal,
      'cancel',
    );
    signal.throwIfAborted();
    this.assert();
    const status = orderStatusResponseSchema.parse(response.data);
    if (
      status.status === 'order' &&
      status.order.order.coin === record.reference.key.coin &&
      status.order.order.oid === record.oid
    ) {
      const s = status.order.status;
      if (s === 'filled' || s === 'canceled' || s.endsWith('Canceled'))
        this.#dirtyOrders.add(record.oid);
      if (s === 'filled' || compareExact(status.order.order.sz, status.order.order.origSz) !== 0) {
        if (EXECUTION_PROFILE.trial) await this.journal.noteTrialFills(scope.account, [record.oid]);
        this.invalidatePreviewFacts();
        this.#financialInvalidatedAt = Date.now();
      }
      if (s === 'filled') return this.journal.updateCancel(scope, id, 'filled', 'ORDER_FILLED');
      if (s === 'canceled' || s.endsWith('Canceled'))
        return this.journal.updateCancel(scope, id, 'canceled', 'ORDER_CANCELED');
    }
    return record;
  }
  async recoverOrder(oid: number) {
    this.assert();
    const journals = await this.journal.all(this.binding.account, [oid]);
    for (const j of journals) {
      const intent = j.intents.find((i) => i.oid === oid);
      if (!intent) continue;
      const recovery = new RecoverySession(
        this.journal,
        j.scope,
        new TestnetRecoveryTransport(j.scope, 'cancel'),
      );
      const stop = () => recovery.close();
      this.abort.signal.addEventListener('abort', stop);
      try {
        await recovery.recover(intent.clientIntentId);
      } finally {
        recovery.close();
        this.abort.signal.removeEventListener('abort', stop);
      }
      this.assert();
      return;
    }
  }
  async recoverAll(
    options: { automatic?: boolean; signal?: AbortSignal; request?: ExecutionSyncRequest } = {},
  ): Promise<{ complete: boolean; more: boolean; urgent?: boolean; retryAfterMs?: number }> {
    const automatic = options.automatic ?? false;
    if (automatic && this.#automaticRecovery) throw new Error('ACTION_IN_PROGRESS');
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.abort.signal,
      controller.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    if (automatic) this.#recoveryAbort = controller;
    const timer = automatic ? setTimeout(() => controller.abort(), 12_000) : null;
    const operation = this.lock(async () => {
      signal.throwIfAborted();
      const journals = await this.journal.all(this.binding.account, [
        ...new Set([...this.#dirtyOrders, ...(options.request?.orderIds ?? [])]),
      ]);
      const work = await this.journal.work(this.binding.account);
      const activeIds = new Set(
        work
          .filter((w) => ['checking', 'sending'].includes(w.state) && w.activeUntil > Date.now())
          .flatMap((w) => [w.intentId, w.cancelId]),
      );
      const localOids = new Set(
        journals.flatMap((j) => j.intents.flatMap((i) => (i.oid === null ? [] : [i.oid]))),
      );
      for (const oid of options.request?.orderIds ?? [])
        if (localOids.has(oid)) this.#dirtyOrders.add(oid);
      // External orders have no local journal row to recover. Retain their list
      // invalidation even if an in-flight write defers this cycle's display read.
      if (options.request?.orderIds.some((oid) => !localOids.has(oid)))
        this.#externalOrdersVersion++;
      // A new cancel/order can change the very evidence recovery is about to read.
      // Let the admitted write finish before starting another background sweep.
      if (
        automatic &&
        work.some(
          (w) =>
            (w.state === 'queued' && w.expiresAt > Date.now()) ||
            (['checking', 'sending'].includes(w.state) && w.activeUntil > Date.now()),
        )
      )
        return { complete: false, more: true, retryAfterMs: 250 };
      // Globally fair ordering across old signers; a periodic force check must not starve later rows.
      const candidates = journals
        .flatMap((j) => [
          ...j.intents
            .filter(
              (i) =>
                !activeIds.has(i.clientIntentId) &&
                (intentNeedsRecovery(i) || (i.oid !== null && this.#dirtyOrders.has(i.oid))),
            )
            .map((i) => ({
              key: j.scope.signer + ':' + i.clientIntentId,
              batch: i.batch?.id,
              rank:
                ['prepared', 'unknown'].includes(i.phase) ||
                (i.oid !== null && this.#dirtyOrders.has(i.oid))
                  ? 1
                  : 2,
              dirty:
                (i.oid !== null && this.#dirtyOrders.has(i.oid)) ||
                (i.phase === 'unknown' && !!options.request?.orderIds.length),
            })),
          ...j.cancels
            .filter((c) => !activeIds.has(c.id) && ['prepared', 'unknown'].includes(c.phase))
            .map((c) => ({
              key: j.scope.signer + ':cancel:' + c.id,
              batch: c.batch?.id,
              rank: 0,
              dirty: !!options.request?.orderIds.includes(c.oid),
            })),
        ])
        .filter(
          (r) =>
            r.dirty ||
            (!this.#settled.has(r.key) &&
              (options.request?.force || Date.now() - (this.#checked.get(r.key) ?? 0) >= 25_000)),
        )
        .sort(
          (a, b) =>
            a.rank - b.rank ||
            Number(b.dirty) - Number(a.dirty) ||
            (this.#checked.get(a.key) ?? 0) - (this.#checked.get(b.key) ?? 0),
        );
      const selected = candidates[0]?.key;
      const selectedBatch = candidates[0]?.batch;
      const selectedKeys = new Set(
        candidates
          .filter((c) => c.key === selected || (selectedBatch && c.batch === selectedBatch))
          .slice(0, candidates[0]?.rank === 2 && automatic ? 24 : 100)
          .map((c) => c.key),
      );
      let more = false;
      let urgent = !!options.request?.orderIds.some((oid) => !localOids.has(oid));
      for (const j of journals) {
        const source = new TestnetRecoveryTransport(
          j.scope,
          // A changed single order still starts with a cheap background status probe.
          // RecoverySession promotes terminal/uncertain evidence itself. Promoting every
          // open notification spends the foreground reserve during continuous clicking.
          automatic && (candidates[0]?.rank === 2 || !selectedBatch) ? 'background' : 'normal',
        );
        const cohortReads = new ReadBatch(signal, 8);
        const shared = new Map<string, ReturnType<RecoverySource['request']>>();
        const session = new RecoverySession(this.journal, j.scope, {
          request: (input, childSignal, priority) => {
            const key = JSON.stringify(input);
            let result = shared.get(key);
            if (!result) {
              result = cohortReads.run(() => source.request(input, childSignal, priority));
              shared.set(key, result);
            }
            return result;
          },
        });
        const cohort = j.intents.filter((i) => selectedBatch && i.batch?.id === selectedBatch);
        const window = cohort.length
          ? {
              start: Math.max(0, Math.min(...cohort.map((i) => i.createdAtMs)) - 120_000),
              end: Date.now(),
            }
          : undefined;
        const abort = () => session.close();
        signal.addEventListener('abort', abort);
        try {
          await Promise.all(
            j.intents.map(async (i) => {
              if (activeIds.has(i.clientIntentId)) return;
              signal.throwIfAborted();
              this.assert();
              const key = j.scope.signer + ':' + i.clientIntentId;
              const dirty =
                (i.oid !== null && this.#dirtyOrders.has(i.oid)) ||
                (i.phase === 'unknown' && !!options.request?.orderIds.length);
              if (
                automatic &&
                !dirty &&
                (this.#settled.has(key) ||
                  (!options.request?.force && Date.now() - (this.#checked.get(key) ?? 0) < 25_000))
              )
                return;
              // Completed archive rows need no network reads unless a new report names them.
              if (!intentNeedsRecovery(i) && !dirty) return;
              if (automatic && !selectedKeys.has(key)) {
                more = true;
                return;
              }
              if (i.phase === 'prepared') await this.journal.abandon(j.scope, i.clientIntentId);
              else if (i.dispatchStartedAtMs !== null) {
                const result =
                  i.batch?.id === selectedBatch && window
                    ? await session.recover(i.clientIntentId, window)
                    : await session.recover(i.clientIntentId);
                // A trial order still holding a local cash reservation needs a newer
                // account snapshot before the UI can return that cash to available funds.
                if (
                  EXECUTION_PROFILE.trial &&
                  ['filled', 'canceled', 'rejected'].includes(result.phase) &&
                  work.some((w) => w.intentId === i.clientIntentId && w.state !== 'released')
                )
                  this.#financialInvalidatedAt = Date.now();
                if (compareExact(result.filledSize, i.filledSize) > 0) {
                  this.invalidatePreviewFacts();
                  this.#financialInvalidatedAt = Date.now();
                }
                if (result.phase !== 'open' || result.filledSize !== '0') urgent = true;
                if (
                  ['filled', 'canceled', 'rejected'].includes(result.phase) &&
                  compareExact(
                    result.fills.reduce((n, f) => addExact(n, f.sz), '0'),
                    result.filledSize,
                  ) >= 0
                )
                  this.#settled.add(key);
                else this.#settled.delete(key);
              }
              this.#checked.set(key, Date.now());
              if (i.oid !== null) this.#dirtyOrders.delete(i.oid);
            }),
          );
          await Promise.all(
            j.cancels.map(async (c) => {
              if (!activeIds.has(c.id) && ['prepared', 'unknown'].includes(c.phase)) {
                signal.throwIfAborted();
                const key = j.scope.signer + ':cancel:' + c.id;
                if (
                  automatic &&
                  !options.request?.orderIds.includes(c.oid) &&
                  !options.request?.force &&
                  Date.now() - (this.#checked.get(key) ?? 0) < 25_000
                )
                  return;
                if (automatic && !selectedKeys.has(key)) {
                  more = true;
                  return;
                }
                await cohortReads.run(() => this.recoverCancel(j.scope, c.id, signal));
                urgent = true;
                this.#checked.set(key, Date.now());
              }
            }),
          );
        } finally {
          session.close();
          signal.removeEventListener('abort', abort);
        }
      }
      signal.throwIfAborted();
      // A cancel check can invalidate its original intent after the intent loop ran.
      // Drain that new work promptly instead of declaring LIVE until the next 30s poll.
      const newlyDirty = this.#dirtyOrders.size > 0;
      if (newlyDirty) more = true;
      const current = await this.journal.all(this.binding.account);
      const unknown = current.some(
        (j) =>
          j.intents.some((i) => i.phase === 'unknown') ||
          j.cancels.some((c) => c.phase === 'unknown'),
      );
      return {
        complete: !more && !unknown,
        more,
        ...(urgent ? { urgent: true } : {}),
        ...(newlyDirty ? { retryAfterMs: 250 } : {}),
      };
    }, automatic);
    if (automatic) this.#automaticRecovery = operation;
    try {
      return await operation;
    } finally {
      if (timer) clearTimeout(timer);
      if (this.#automaticRecovery === operation) {
        this.#automaticRecovery = null;
        this.#recoveryAbort = null;
      }
    }
  }
}
