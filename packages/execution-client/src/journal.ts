import { trialActionRows } from './trial-guard';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import {
  abandonPrepared,
  executionScopeKey,
  executionScopeSchema,
  immutable,
  intentSchema,
  journalSchema,
  markDispatchStarted,
  prepareIntent,
  prepareIntentBatch,
  nextNonce,
  idsFromEntropy,
  cancelRecordSchema,
  type CancelRecord,
  type TestnetReference,
  decodeExecutionResponse,
  compareExact,
  multiplyExact,
  type ExecutionScope,
  type IntentJournal,
  type IntentSeed,
  type PendingIntent,
} from '@stockperp/execution-domain';
import {
  JOURNAL_VERSION,
  LEDGER_STORES,
  upgradeJournal,
  readSelection,
  persistSelection,
  readSnapshot,
  readArchive,
  type LedgerSelection,
  type ArchiveCursor,
} from './indexed-journal';
import {
  admitWork,
  admitBatch,
  groupKey,
  assertBudget,
  claimWork,
  expireWork,
  releaseWork,
  reservedFunds,
  spendableFunds,
  workSchema,
  type ExecutionWork,
} from './execution-work';

export type JournalPurpose = 'execution' | 'simulation';
export function journalDatabaseName(purpose: JournalPurpose) {
  if (!['execution', 'simulation'].includes(purpose)) throw new Error('INVALID_JOURNAL_PURPOSE');
  return `stockperp-${EXECUTION_PROFILE.network}-${purpose}-v1`;
}
function randomBytes() {
  return crypto.getRandomValues(new Uint8Array(32));
}
export function recoveryToken() {
  return (
    '0x' +
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('')
  );
}
function applyReceipt(i: PendingIntent, raw: unknown): PendingIntent {
  if (i.phase !== 'unknown' || i.recoveryToken !== null) return i;
  const response = decodeExecutionResponse(raw, 'order');
  const next = {
    ...i,
    revision: i.revision + 1,
    updatedAtMs: Math.max(Date.now(), i.updatedAtMs),
  };
  if (response.kind === 'protocol_rejected')
    return { ...next, phase: 'rejected', reason: 'PROTOCOL_REJECTED' };
  if (response.kind !== 'items') return i;
  const item = response.items[0]!;
  if (typeof item === 'string') return i;
  if ('error' in item) return { ...next, phase: 'rejected', reason: 'ITEM_REJECTED' };
  const data = 'resting' in item ? item.resting : item.filled;
  if (data.cloid && data.cloid.toLowerCase() !== i.cloid) return i;
  if ('resting' in item) return { ...next, oid: data.oid, phase: 'open', reason: 'ACK_RESTING' };
  const size = item.filled.totalSz;
  if (compareExact(size, i.seed.draft.quantity) > 0) return i;
  return {
    ...next,
    oid: data.oid,
    phase: compareExact(size, i.seed.draft.quantity) === 0 ? 'filled' : 'partially_filled',
    filledSize: size,
    reason: 'ACK_FILLED',
  };
}
/** Indexed records; strict transactions commit intent, high-water nonce and reservation together. */
export class BrowserIntentJournal {
  readonly name: string;
  constructor(purpose: JournalPurpose = 'execution') {
    this.name = journalDatabaseName(purpose);
  }
  private async database(): Promise<IDBDatabase> {
    if (!globalThis.indexedDB) throw new Error('STORAGE_UNAVAILABLE');
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.name, JOURNAL_VERSION);
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        reject(new Error('STORAGE_OPEN_TIMEOUT'));
      }, 5000);
      request.onupgradeneeded = () => {
        upgradeJournal(request.result, request.transaction!);
      };
      request.onerror = () => {
        clearTimeout(timer);
        reject(new Error('STORAGE_OPEN_FAILED'));
      };
      request.onblocked = () => {
        settled = true;
        clearTimeout(timer);
        reject(new Error('STORAGE_BLOCKED'));
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        if (settled) {
          request.result.close();
          return;
        }
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }
  private async transaction<T>(
    scopeInput: ExecutionScope,
    update: (
      journal: IntentJournal,
      work: ExecutionWork[],
    ) => { journal: IntentJournal; value: T; work?: ExecutionWork[] | undefined },
    selection: LedgerSelection = 'active',
  ): Promise<T> {
    const scope = executionScopeSchema.parse(scopeInput),
      key = executionScopeKey(scope);
    if (!globalThis.navigator?.locks) throw new Error('CROSS_TAB_LOCK_UNAVAILABLE');
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 5000);
    try {
      return await navigator.locks.request(
        this.name + ':' + key,
        { mode: 'exclusive', signal: timeout.signal },
        async () => {
          clearTimeout(timer);
          const db = await this.database();
          try {
            return await new Promise<T>((resolve, reject) => {
              const tx = db.transaction([...LEDGER_STORES], 'readwrite', { durability: 'strict' });
              let result: T, failure: unknown;
              let selected: IntentJournal;
              const workRequest = tx.objectStore('work').index('account').getAll(scope.account);
              let ready = 0;
              const apply = () => {
                if (++ready !== 2) return;
                try {
                  const current = selected;
                  if (
                    executionScopeKey(current.scope) !== key ||
                    current.scope.account !== scope.account
                  )
                    throw new Error('STORAGE_SCOPE_MISMATCH');
                  const work = workRequest.result.map((w) => workSchema.parse(w));
                  const changed = update(current, work),
                    checked = journalSchema.parse(changed.journal);
                  if (
                    executionScopeKey(checked.scope) !== key ||
                    checked.scope.account !== scope.account
                  )
                    throw new Error('STORAGE_SCOPE_MISMATCH');
                  result = changed.value;
                  persistSelection(tx, current, checked);
                  for (const w of changed.work ?? [])
                    tx.objectStore('work').put(workSchema.parse(w));
                } catch (error) {
                  failure = error;
                  tx.abort();
                }
              };
              readSelection(
                tx,
                scope,
                selection,
                (j) => {
                  selected = j;
                  apply();
                },
                (error) => {
                  failure = error;
                },
              );
              workRequest.onsuccess = apply;
              tx.oncomplete = () => resolve(immutable(result));
              tx.onabort = () => reject(failure ?? new Error('STORAGE_TRANSACTION_FAILED'));
              tx.onerror = () => {
                failure ??= new Error('STORAGE_TRANSACTION_FAILED');
              };
            });
          } finally {
            db.close();
          }
        },
      );
    } finally {
      clearTimeout(timer);
    }
  }
  private async workTransaction<T>(
    account: string,
    update: (rows: ExecutionWork[]) => { rows: ExecutionWork[]; value: T },
  ) {
    if (!globalThis.navigator?.locks) throw new Error('CROSS_TAB_LOCK_UNAVAILABLE');
    const db = await this.database();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('work', 'readwrite', { durability: 'strict' }),
          store = tx.objectStore('work');
        const req = store.index('account').getAll(account.toLowerCase());
        let value: T, failure: unknown;
        req.onsuccess = () => {
          try {
            const old = req.result.map((w) => workSchema.parse(w));
            const changed = update(expireWork(old));
            for (const row of changed.rows) {
              if (row.scope.account !== account.toLowerCase())
                throw new Error('STORAGE_SCOPE_MISMATCH');
              // Tombstones outlive every admissible balance snapshot, preventing stale-budget reuse.
              if (!row.trial && row.state === 'released' && Date.now() - row.releasedAt > 60_000)
                store.delete(row.id);
              else store.put(workSchema.parse(row));
            }
            value = changed.value;
          } catch (error) {
            failure = error;
            tx.abort();
          }
        };
        tx.oncomplete = () => resolve(immutable(value));
        tx.onabort = () => reject(failure ?? new Error('STORAGE_TRANSACTION_FAILED'));
        tx.onerror = () => {
          failure ??= new Error('STORAGE_TRANSACTION_FAILED');
        };
      });
    } finally {
      db.close();
    }
  }
  verifyTrialAction(
    account: string,
    action: unknown,
    nonce: number,
    expiry: number | undefined,
    sending: boolean,
  ) {
    return this.workTransaction(account, (rows) => {
      const selected = trialActionRows(rows, account, action, nonce, expiry, sending);
      return {
        rows: sending
          ? rows.map((w) =>
              selected.includes(w) ? { ...w, trial: { ...w.trial!, sent: true } } : w,
            )
          : rows,
        value: undefined,
      };
    });
  }
  async checkTrialResting(
    account: string,
    open: readonly { oid: number; coin: string; sz: string; origSz: string }[],
  ) {
    const issue = await this.workTransaction(account, (rows) => {
      let missing = false;
      let filled = false;
      const next = rows.map((w) => {
        if (
          !w.trial ||
          w.trial.run !== EXECUTION_PROFILE.trial?.id ||
          w.kind !== 'order' ||
          w.trial.closed ||
          w.oid === null
        )
          return w;
        const observed = open.find((o) => o.oid === w.oid && o.coin === w.coin);
        if (!observed) missing = true;
        else if (compareExact(observed.sz, observed.origSz) !== 0) {
          filled = true;
          return { ...w, trial: { ...w.trial, paused: true } };
        }
        return w;
      });
      return { rows: next, value: filled ? 'TRIAL_PAUSED' : missing ? 'TRIAL_RECHECK' : null };
    });
    if (issue) throw new Error(issue);
  }
  noteTrialFills(account: string, oids: readonly number[]) {
    return this.workTransaction(account, (rows) => ({
      rows: rows.map((w) =>
        w.trial &&
        w.trial.run === EXECUTION_PROFILE.trial?.id &&
        w.kind === 'order' &&
        w.oid !== null &&
        oids.includes(w.oid)
          ? { ...w, trial: { ...w.trial, paused: true } }
          : w,
      ),
      value: undefined,
    }));
  }
  pauseTrial(account: string, workId: string) {
    return this.workTransaction(account, (rows) => ({
      rows: rows.map((w) =>
        w.trial && (w.id === workId || w.batch?.id === workId)
          ? { ...w, trial: { ...w.trial, paused: true } }
          : w,
      ),
      value: undefined,
    }));
  }
  work(account: string) {
    return this.workTransaction(account, (rows) => ({ rows, value: rows }));
  }
  reserveBatchWork(inputs: ExecutionWork[], available: string, fundsAt: number) {
    return this.workTransaction(inputs[0]!.scope.account, (rows) => ({
      rows: admitBatch(rows, inputs, available, fundsAt),
      value: inputs,
    }));
  }
  reserveWork(work: ExecutionWork, available: string, fundsAt: number) {
    if (work.batch) throw new Error('BATCH_MISMATCH');
    return this.workTransaction(work.scope.account, (rows) => ({
      rows: admitWork(rows, work, available, fundsAt),
      value: work,
    }));
  }
  claimWork(account: string, id: string) {
    return this.workTransaction(account, (rows) => {
      const claimed = claimWork(rows, id);
      return {
        rows: claimed
          ? rows.map((w) =>
              groupKey(w) === groupKey(claimed)
                ? { ...w, state: claimed.state, activeUntil: claimed.activeUntil }
                : w,
            )
          : rows,
        value: claimed,
      };
    });
  }
  stopWork(account: string, id: string) {
    return this.workTransaction(account, (rows) => {
      const row = rows.find((w) => w.id === id);
      if (!row || !['queued', 'checking'].includes(row.state)) return { rows, value: false };
      const members = rows.filter((w) => groupKey(w) === groupKey(row));
      if (members.some((w) => !['queued', 'checking'].includes(w.state)))
        return { rows, value: false };
      return {
        rows: rows.map((w) => (groupKey(w) === groupKey(row) ? releaseWork(w) : w)),
        value: true,
      };
    });
  }
  async budget(account: string, pool: string, available: string, fundsAt: number, except?: string) {
    const rows = await this.work(account);
    const reserved = reservedFunds(rows, pool, fundsAt, except);
    return { reserved, available: spendableFunds(available, reserved) };
  }
  finishWork(account: string, id: string) {
    return this.workTransaction(account, (rows) => ({
      rows: rows.map((w) => {
        if (
          groupKey(w) !== groupKey(rows.find((r) => r.id === id) ?? w) ||
          !rows.some((r) => r.id === id) ||
          w.state === 'released'
        )
          return w;
        if (w.trial && w.kind === 'cancel' && w.trial.sent && w.state === 'sending')
          return { ...w, state: 'unknown' as const, activeUntil: 0 };
        if (w.kind === 'cancel' || !w.intentId) return releaseWork(w);
        return w.state === 'sending'
          ? { ...w, state: 'unknown' as const, activeUntil: 0 }
          : { ...w, activeUntil: 0 };
      }),
      value: undefined,
    }));
  }
  reconcileFunds(account: string, pool: string, dex: string, fundsAt: number, openOids: number[]) {
    return this.workTransaction(account, (rows) => ({
      rows: rows.map((w) => {
        if (
          w.pool !== pool ||
          w.state !== 'settling' ||
          fundsAt <= w.acknowledgedAt ||
          (w.coin.includes(':') ? 'xyz' : '') !== dex
        )
          return w;
        // Handoff only after a newer account read and an observed open order or verified terminal result.
        return w.terminal || (w.oid !== null && openOids.includes(w.oid)) ? releaseWork(w) : w;
      }),
      value: undefined,
    }));
  }
  async read(scopeInput: ExecutionScope) {
    const scope = executionScopeSchema.parse(scopeInput);
    const db = await this.database();
    try {
      // A targeted metadata read also enforces signer/account binding for empty snapshots.
      const empty = await this.transaction(
        scope,
        (journal) => ({ journal, value: journal }),
        'none',
      );
      return (await readSnapshot(db, scope.account, scope))[0] ?? empty;
    } finally {
      db.close();
    }
  }
  async all(account: string, extraOids: readonly number[] = []) {
    const db = await this.database();
    try {
      return await readSnapshot(db, account.toLowerCase(), undefined, extraOids);
    } finally {
      db.close();
    }
  }
  async archive(account: string, after: ArchiveCursor | null = null, limit = 50) {
    const db = await this.database();
    try {
      return await readArchive(db, account.toLowerCase(), after, limit);
    } finally {
      db.close();
    }
  }
  cancelRecord(scope: ExecutionScope, id: string) {
    return this.transaction(scope, (journal) => ({ journal, value: journal.cancels[0] }), {
      kind: 'cancel',
      id,
    });
  }
  /** Fence a suspended worker before it enters the transport. Never renew a stale lease. */
  dispatchDeadline(account: string, id: string) {
    return this.workTransaction(account, (rows) => {
      const work = rows.find((w) => w.id === id);
      if (!work || work.state !== 'sending' || work.activeUntil <= Date.now())
        throw new Error('QUEUE_EXPIRED');
      return { rows, value: Math.min(work.expiresAt, work.activeUntil) };
    });
  }
  reserveNonce(scope: ExecutionScope, now = Date.now()) {
    return this.transaction(
      scope,
      (journal) => {
        const nonce = nextNonce(journal.lastNonce, now);
        return { journal: { ...journal, lastNonce: nonce }, value: nonce };
      },
      'none',
    );
  }
  prepareCancel(
    scope: ExecutionScope,
    reference: TestnetReference,
    oid: number,
    now = Date.now(),
    workId?: string,
  ) {
    return this.transaction(scope, (journal, work) => {
      const task = work.find((w) => w.id === workId);
      if (
        workId &&
        (!task ||
          task.state !== 'checking' ||
          task.expiresAt <= now ||
          task.scope.signer !== scope.signer ||
          task.oid !== oid ||
          task.coin !== reference.key.coin)
      )
        throw new Error('QUEUE_REMOVED');
      if (journal.cancels.length >= 500) throw new Error('JOURNAL_CAPACITY');
      if (journal.cancels.some((c) => c.oid === oid && ['prepared', 'unknown'].includes(c.phase)))
        throw new Error('CANCEL_UNRESOLVED');
      const nonce = nextNonce(journal.lastNonce, now);
      const record = cancelRecordSchema.parse({
        id: idsFromEntropy(randomBytes()).clientIntentId,
        reference,
        oid,
        nonce,
        createdAtMs: now,
        phase: 'prepared',
        reason: 'LOCAL_ONLY_NOT_SENT',
      });
      return {
        journal: { ...journal, lastNonce: nonce, cancels: [...journal.cancels, record] },
        value: record,
        work: task
          ? work.map((w) =>
              w.id === task.id
                ? {
                    ...w,
                    cancelId: record.id,
                    ...(w.trial ? { trial: { ...w.trial, nonce, asset: reference.assetId } } : {}),
                  }
                : w,
            )
          : undefined,
      };
    });
  }
  updateCancel(scope: ExecutionScope, id: string, phase: CancelRecord['phase'], reason: string) {
    return this.transaction(
      scope,
      (journal, work) => {
        const index = journal.cancels.findIndex((c) => c.id === id);
        if (index < 0) throw new Error('CANCEL_NOT_FOUND');
        const previous = journal.cancels[index]!;
        if (['canceled', 'filled', 'rejected', 'abandoned'].includes(previous.phase))
          return { journal, value: previous };
        if (phase === 'unknown' && previous.phase !== 'prepared')
          throw new Error('CANCEL_ALREADY_DISPATCHED');
        const record = cancelRecordSchema.parse({ ...previous, phase, reason }),
          cancels = journal.cancels.slice();
        cancels[index] = record;
        const task = work.find((w) => w.cancelId === id);
        if (
          phase === 'unknown' &&
          task &&
          (task.state !== 'checking' || task.expiresAt <= Date.now())
        )
          throw new Error('QUEUE_REMOVED');
        return {
          journal: { ...journal, cancels },
          value: record,
          work: task
            ? work.map((w) =>
                w.id !== task.id
                  ? w
                  : phase === 'unknown'
                    ? { ...w, state: 'sending', activeUntil: Date.now() + 15_000 }
                    : releaseWork(w),
              )
            : undefined,
        };
      },
      { kind: 'cancel', id },
    );
  }
  recordResponse(scope: ExecutionScope, id: string, raw: unknown) {
    return this.change(scope, id, (i) => applyReceipt(i, raw));
  }

  prepare(seed: IntentSeed, now = Date.now()) {
    return this.transaction(seed.scope, (journal) => {
      const next = prepareIntent(journal, seed, now, randomBytes());
      return { journal: next.journal, value: next.intent };
    });
  }
  /** One durable transaction assigns nonce/intent and updates the account-wide reservation. */
  prepareReserved(
    seed: IntentSeed,
    workId: string,
    amount: string,
    available: string,
    fundsAt: number,
    now = Date.now(),
  ) {
    return this.transaction(seed.scope, (journal, work) => {
      const task = work.find((w) => w.id === workId);
      if (
        !task ||
        task.state !== 'checking' ||
        task.expiresAt <= now ||
        task.scope.signer !== seed.scope.signer ||
        task.coin !== seed.reference.key.coin
      )
        throw new Error('QUEUE_REMOVED');
      if (
        task.trial &&
        compareExact(task.trial.notional, multiplyExact(seed.draft.price, seed.draft.quantity)) !==
          0
      )
        throw new Error('TRIAL_SCOPE');
      const updated = { ...task, amount };
      assertBudget(work, updated, available, fundsAt, now);
      const covered = work
        .filter(
          (w) => w.state !== 'released' && w.intentId && w.scope.account === seed.scope.account,
        )
        .map((w) => w.intentId!);
      const next = prepareIntent(journal, seed, now, randomBytes(), covered);
      return {
        journal: next.journal,
        value: next.intent,
        work: work.map((w) =>
          w.id === workId
            ? {
                ...updated,
                intentId: next.intent.clientIntentId,
                ...(updated.trial
                  ? {
                      trial: {
                        ...updated.trial,
                        nonce: next.intent.nonce,
                        asset: seed.reference.assetId,
                        cloid: next.intent.cloid,
                        buy: seed.draft.side === 'buy',
                        price: seed.draft.price,
                        size: seed.draft.quantity,
                      },
                    }
                  : {}),
              }
            : w,
        ),
      };
    });
  }

  prepareBatchReserved(
    seeds: IntentSeed[],
    workIds: string[],
    amounts: string[],
    available: string,
    fundsAt: number,
  ) {
    const scope = seeds[0]!.scope,
      now = Date.now();
    return this.transaction(scope, (journal, work) => {
      const tasks = workIds.map((id) => work.find((w) => w.id === id)!);
      this.assertBatchTasks(tasks, seeds.length, now);
      const revised = work.map((w) =>
        workIds.includes(w.id) ? { ...w, amount: amounts[workIds.indexOf(w.id)]! } : w,
      );
      for (const task of tasks) {
        const index = workIds.indexOf(task.id);
        if (
          task.scope.signer !== scope.signer ||
          task.coin !== seeds[index]!.reference.key.coin ||
          seeds[index]!.draft.reduceOnly
        )
          throw new Error('BATCH_MISMATCH');
        assertBudget(
          revised,
          revised.find((w) => w.id === task.id)!,
          available,
          fundsAt,
          now,
        );
      }
      const covered = work
        .filter((w) => w.state !== 'released' && w.intentId)
        .map((w) => w.intentId!);
      const next = prepareIntentBatch(
        journal,
        seeds,
        now,
        seeds.map(() => randomBytes()),
        tasks[0]!.batch!.id,
        covered,
      );
      return {
        journal: next.journal,
        value: next.intents,
        work: revised.map((w) => {
          const index = workIds.indexOf(w.id);
          return index < 0 ? w : { ...w, intentId: next.intents[index]!.clientIntentId };
        }),
      };
    });
  }
  private assertBatchTasks(tasks: ExecutionWork[], count: number, now: number) {
    if (count < 2 || count > 100 || tasks.length !== count || !tasks[0]?.batch)
      throw new Error('BATCH_SIZE');
    if (
      tasks.some(
        (w, index) =>
          !w ||
          w.state !== 'checking' ||
          w.expiresAt <= now ||
          w.batch?.index !== index ||
          w.batch.count !== count ||
          w.batch.id !== tasks[0]!.batch!.id,
      )
    )
      throw new Error('QUEUE_REMOVED');
  }
  prepareBatchCancel(
    scope: ExecutionScope,
    reference: TestnetReference,
    oids: number[],
    workIds: string[],
  ) {
    const now = Date.now();
    return this.transaction(scope, (journal, work) => {
      const tasks = workIds.map((id) => work.find((w) => w.id === id)!);
      this.assertBatchTasks(tasks, oids.length, now);
      if (journal.cancels.length + oids.length > 500) throw new Error('JOURNAL_CAPACITY');
      if (
        new Set(oids).size !== oids.length ||
        tasks.some(
          (w, index) =>
            w.oid !== oids[index] ||
            w.coin !== reference.key.coin ||
            w.scope.signer !== scope.signer,
        )
      )
        throw new Error('BATCH_MISMATCH');
      if (
        journal.cancels.some(
          (c) => oids.includes(c.oid) && ['prepared', 'unknown'].includes(c.phase),
        )
      )
        throw new Error('CANCEL_UNRESOLVED');
      const nonce = nextNonce(journal.lastNonce, now);
      const records = oids.map((oid, index) =>
        cancelRecordSchema.parse({
          id: idsFromEntropy(randomBytes()).clientIntentId,
          reference,
          oid,
          nonce,
          batch: tasks[index]!.batch,
          createdAtMs: now,
          phase: 'prepared',
          reason: 'LOCAL_ONLY_NOT_SENT',
        }),
      );
      return {
        journal: { ...journal, lastNonce: nonce, cancels: [...journal.cancels, ...records] },
        value: records,
        work: work.map((w) => {
          const index = workIds.indexOf(w.id);
          return index < 0
            ? w
            : {
                ...w,
                cancelId: records[index]!.id,
                ...(w.trial ? { trial: { ...w.trial, nonce, asset: reference.assetId } } : {}),
              };
        }),
      };
    });
  }
  batchDispatch(scope: ExecutionScope, batchId: string, abandon = false, beforeTransport = false) {
    return this.transaction(
      scope,
      (journal, work) => {
        const rows = [...journal.intents, ...journal.cancels];
        if (rows.length < 2 || rows.length !== rows[0]?.batch?.count)
          throw new Error('BATCH_MISMATCH');
        const tasks = work
          .filter((w) => w.batch?.id === batchId)
          .sort((a, b) => a.batch!.index - b.batch!.index);
        if (!abandon) this.assertBatchTasks(tasks, rows.length, Date.now());
        const intents = journal.intents.map((i) => {
          if (!abandon) return markDispatchStarted(i, Date.now());
          if (!beforeTransport) return abandonPrepared(i, Date.now());
          if (
            i.phase !== 'unknown' ||
            i.recoveryToken !== null ||
            i.reason !== 'DISPATCH_RESULT_UNKNOWN'
          )
            throw new Error('CANNOT_PROVE_LOCAL_ONLY');
          return intentSchema.parse({
            ...i,
            phase: 'abandoned',
            dispatchStartedAtMs: null,
            reason: 'STOPPED_BEFORE_TRANSPORT',
            revision: i.revision + 1,
            updatedAtMs: Math.max(Date.now(), i.updatedAtMs),
          });
        });
        const cancels = journal.cancels.map((c) => {
          if (c.phase !== (beforeTransport ? 'unknown' : 'prepared'))
            throw new Error('CANCEL_ALREADY_DISPATCHED');
          return cancelRecordSchema.parse({
            ...c,
            phase: abandon ? 'abandoned' : 'unknown',
            reason: abandon ? 'LOCAL_ONLY_ABANDONED' : 'CANCEL_RESULT_UNKNOWN',
          });
        });
        return {
          journal: { ...journal, intents, cancels },
          value: { intents, cancels },
          work: work.map((w) =>
            w.batch?.id !== batchId
              ? w
              : abandon
                ? releaseWork(w)
                : { ...w, state: 'sending', activeUntil: Date.now() + 15_000 },
          ),
        };
      },
      { batch: batchId },
    );
  }
  batchRecords(scope: ExecutionScope, batchId: string) {
    return this.transaction(
      scope,
      (journal) => ({
        journal,
        value: {
          intents: journal.intents.sort((a, b) => a.batch!.index - b.batch!.index),
          cancels: journal.cancels.sort((a, b) => a.batch!.index - b.batch!.index),
        },
      }),
      { batch: batchId },
    );
  }
  async batchResponse(
    scope: ExecutionScope,
    batchId: string,
    kind: 'order' | 'cancel',
    raw: unknown,
  ) {
    // Shape/count is checked against the durable cohort before any child is accepted.
    const rows = await this.transaction(
      scope,
      (journal) => ({ journal, value: kind === 'order' ? journal.intents : journal.cancels }),
      { batch: batchId },
    );
    if (rows.length < 2 || rows.length !== rows[0]?.batch?.count) throw new Error('BATCH_MISMATCH');
    const response = decodeExecutionResponse(raw, kind, rows.length);
    const ordered = [...rows].sort((a, b) => a.batch!.index - b.batch!.index);
    if (response.kind === 'unknown') return ordered;
    // Each receipt commit is independently durable; interruption leaves remaining children unknown.
    return Promise.all(
      ordered.map((row, index) => {
        if (kind === 'order')
          return this.recordResponse(
            scope,
            (row as PendingIntent).clientIntentId,
            response.kind === 'protocol_rejected'
              ? raw
              : {
                  status: 'ok',
                  response: { type: 'order', data: { statuses: [response.items[index]] } },
                },
          );
        const item = response.kind === 'items' ? response.items[index] : null;
        return response.kind === 'protocol_rejected' ||
          (typeof item === 'object' && item && 'error' in item)
          ? this.updateCancel(scope, (row as CancelRecord).id, 'rejected', 'CANCEL_REJECTED')
          : Promise.resolve(row);
      }),
    );
  }
  private change(scope: ExecutionScope, id: string, fn: (current: PendingIntent) => PendingIntent) {
    return this.transaction(
      scope,
      (journal, work) => {
        const index = journal.intents.findIndex((i) => i.clientIntentId === id);
        if (index < 0) throw new Error('INTENT_NOT_FOUND');
        const next = intentSchema.parse(fn(journal.intents[index]!));
        const intents = journal.intents.slice();
        intents[index] = next;
        const task = work.find((w) => w.intentId === id);
        let changed = task;
        if (task) {
          if (
            next.reason === 'DISPATCH_RESULT_UNKNOWN' &&
            journal.intents[index]!.phase === 'prepared'
          ) {
            if (task.state !== 'checking' || task.expiresAt <= Date.now())
              throw new Error('QUEUE_REMOVED');
            changed = { ...task, state: 'sending', activeUntil: Date.now() + 15_000 };
          } else if (task.state !== 'released') {
            if (['abandoned', 'rejected'].includes(next.phase)) changed = releaseWork(task);
            else if (['open', 'partially_filled', 'filled', 'canceled'].includes(next.phase))
              changed = {
                ...task,
                state: 'settling',
                oid: next.oid,
                acknowledgedAt: Date.now(),
                activeUntil: 0,
                terminal: ['filled', 'canceled'].includes(next.phase),
              };
          }
        }
        if (changed?.trial) {
          const uncertain = next.phase === 'unknown' && next.reason !== 'DISPATCH_RESULT_UNKNOWN';
          const paused =
            changed.trial.paused ||
            uncertain ||
            next.phase === 'filled' ||
            next.phase === 'partially_filled' ||
            compareExact(next.filledSize, '0') > 0;
          changed = {
            ...changed,
            oid: next.oid ?? changed.oid,
            trial: {
              ...changed.trial,
              paused,
              closed:
                changed.trial.closed || ['canceled', 'abandoned', 'rejected'].includes(next.phase),
            },
          };
        }
        return {
          journal: { ...journal, intents },
          value: next,
          work: changed ? work.map((w) => (w.id === changed!.id ? changed! : w)) : undefined,
        };
      },
      { kind: 'intent', id },
    );
  }
  markDispatch(scope: ExecutionScope, id: string, now = Date.now()) {
    return this.change(scope, id, (i) => markDispatchStarted(i, now));
  }
  abandon(scope: ExecutionScope, id: string, now = Date.now()) {
    return this.change(scope, id, (i) => abandonPrepared(i, now));
  }
  /** Only the executor calls this when it has NOT entered the Exchange transport. */
  abandonBeforeTransport(scope: ExecutionScope, id: string) {
    return this.change(scope, id, (i) => {
      if (
        i.phase !== 'unknown' ||
        i.reason !== 'DISPATCH_RESULT_UNKNOWN' ||
        i.recoveryToken !== null
      )
        throw new Error('CANNOT_PROVE_LOCAL_ONLY');
      return {
        ...i,
        phase: 'abandoned',
        dispatchStartedAtMs: null,
        reason: 'STOPPED_BEFORE_TRANSPORT',
        revision: i.revision + 1,
        updatedAtMs: Math.max(Date.now(), i.updatedAtMs),
      };
    });
  }
  startRecovery(scope: ExecutionScope, id: string, token: string) {
    return this.change(scope, id, (i) => {
      if (i.dispatchStartedAtMs === null) throw new Error('INTENT_NOT_DISPATCHED');
      return { ...i, recoveryToken: token, revision: i.revision + 1 };
    });
  }
  commitRecovery(
    scope: ExecutionScope,
    id: string,
    token: string,
    revision: number,
    fn: (current: PendingIntent) => PendingIntent,
  ) {
    return this.change(scope, id, (i) =>
      i.recoveryToken === token && i.revision === revision ? fn(i) : i,
    );
  }
}
