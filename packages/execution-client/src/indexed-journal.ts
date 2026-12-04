import {
  addExact,
  compareExact,
  executionScopeKey,
  executionScopeSchema,
  intentSchema,
  cancelRecordSchema,
  journalSchema,
  newJournal,
  type ExecutionScope,
  type IntentJournal,
  type PendingIntent,
  type CancelRecord,
} from '@stockperp/execution-domain';
import { z } from 'zod';

export const JOURNAL_VERSION = 4;
export const LEDGER_STORES = ['scopes', 'records', 'events', 'work'] as const;
const metaSchema = z.strictObject({
  key: z.string(),
  scope: executionScopeSchema,
  lastNonce: z.number().int().nonnegative().safe(),
});
export type LedgerRecord = {
  key: string;
  scopeKey: string;
  account: string;
  kind: 'intent' | 'cancel';
  id: string;
  nonce: number;
  nonceIndex: number;
  batchKey?: string;
  active: number;
  time: number;
  oid?: number;
  cloid?: string;
  data: PendingIntent | CancelRecord;
};
export type ArchiveCursor = [string, number, string];
export type ArchivePage = { records: LedgerRecord[]; cursor: ArchiveCursor | null };
export type LedgerSelection =
  'active' | 'none' | { kind: 'intent' | 'cancel'; id: string } | { batch: string };
const keyFor = (scope: ExecutionScope, kind: string, id: string) =>
  `${executionScopeKey(scope)}:${kind}:${id}`;

// A terminal acknowledgement can still be missing fills/fees. Keep it in recovery until reconciled.
export function intentNeedsRecovery(i: PendingIntent) {
  if (['rejected', 'abandoned'].includes(i.phase)) return false;
  if (!['filled', 'canceled'].includes(i.phase)) return true;
  return (
    compareExact(
      i.fills.reduce((n, f) => addExact(n, f.sz), '0'),
      i.filledSize,
    ) < 0
  );
}
export function ledgerRecord(
  scope: ExecutionScope,
  kind: 'intent' | 'cancel',
  raw: PendingIntent | CancelRecord,
): LedgerRecord {
  const data = kind === 'intent' ? intentSchema.parse(raw) : cancelRecordSchema.parse(raw);
  const intent = kind === 'intent' ? (data as PendingIntent) : null;
  const id = intent ? intent.clientIntentId : (data as CancelRecord).id;
  if (
    intent &&
    (executionScopeKey(intent.seed.scope) !== executionScopeKey(scope) ||
      intent.seed.scope.account !== scope.account)
  )
    throw new Error('STORAGE_SCOPE_MISMATCH');
  return {
    key: keyFor(scope, kind, id),
    scopeKey: executionScopeKey(scope),
    account: scope.account,
    kind,
    id,
    nonce: data.nonce,
    nonceIndex: data.batch?.index ?? 0,
    ...(data.batch ? { batchKey: data.batch.id } : {}),
    active: Number(
      intent ? intentNeedsRecovery(intent) : ['prepared', 'unknown'].includes(data.phase),
    ),
    time: intent ? intent.updatedAtMs : data.createdAtMs,
    ...(data.oid === null ? {} : { oid: data.oid }),
    ...(intent ? { cloid: intent.cloid } : {}),
    data,
  };
}
function writeRecord(tx: IDBTransaction, row: LedgerRecord, migrated = false, created = false) {
  if (created || migrated) tx.objectStore('records').add(row);
  else tx.objectStore('records').put(row);
  tx.objectStore('events').add({
    recordKey: row.key,
    scopeKey: row.scopeKey,
    account: row.account,
    kind: row.kind,
    id: row.id,
    nonce: row.nonce,
    phase: row.data.phase,
    reason: row.data.reason,
    revision: 'revision' in row.data ? row.data.revision : null,
    at: row.time,
    migrated,
  });
}

/** The versionchange transaction is all-or-nothing. The original signers store is an untouched backup. */
export function upgradeJournal(db: IDBDatabase, tx: IDBTransaction) {
  if (!db.objectStoreNames.contains('signers')) db.createObjectStore('signers');
  if (!db.objectStoreNames.contains('work')) {
    db.createObjectStore('work', { keyPath: 'id' }).createIndex('account', 'scope.account');
  }
  if (db.objectStoreNames.contains('scopes')) {
    const records = tx.objectStore('records');
    records.deleteIndex('nonce');
    records.createIndex('nonce', ['scopeKey', 'nonce', 'nonceIndex'], { unique: true });
    records.createIndex('batch', ['scopeKey', 'batchKey']);
    const cursor = records.openCursor();
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      try {
        const row = cursor.result.value as LedgerRecord;
        const data =
          row.kind === 'intent' ? intentSchema.parse(row.data) : cancelRecordSchema.parse(row.data);
        cursor.result.update({
          ...row,
          nonceIndex: data.batch?.index ?? 0,
          ...(data.batch ? { batchKey: data.batch.id } : {}),
        });
        cursor.result.continue();
      } catch {
        tx.abort();
      }
    };
    return;
  }
  const scopes = db.createObjectStore('scopes', { keyPath: 'key' });
  scopes.createIndex('account', 'scope.account');
  const records = db.createObjectStore('records', { keyPath: 'key' });
  records.createIndex('scopeActive', ['scopeKey', 'active']);
  records.createIndex('accountActive', ['account', 'active']);
  records.createIndex('accountTime', ['account', 'time', 'key']);
  records.createIndex('scopeTime', ['scopeKey', 'time', 'key']);
  records.createIndex('oid', ['account', 'oid']);
  records.createIndex('nonce', ['scopeKey', 'nonce', 'nonceIndex'], { unique: true });
  records.createIndex('batch', ['scopeKey', 'batchKey']);
  records.createIndex('cloid', ['scopeKey', 'cloid'], { unique: true });
  const events = db.createObjectStore('events', { keyPath: 'sequence', autoIncrement: true });
  events.createIndex('record', 'recordKey');
  events.createIndex('account', 'account');
  const cursor = tx.objectStore('signers').openCursor();
  cursor.onsuccess = () => {
    if (!cursor.result) return;
    try {
      const j = journalSchema.parse(cursor.result.value);
      const key = executionScopeKey(j.scope);
      if (cursor.result.key !== key) throw new Error('STORAGE_SCOPE_MISMATCH');
      scopes.add({ key, scope: j.scope, lastNonce: j.lastNonce });
      for (const i of j.intents) writeRecord(tx, ledgerRecord(j.scope, 'intent', i), true);
      for (const c of j.cancels) writeRecord(tx, ledgerRecord(j.scope, 'cancel', c), true);
      cursor.result.continue();
    } catch {
      tx.abort(); // Includes corrupt records; never silently discard an unknown order.
    }
  };
}

export function readSelection(
  tx: IDBTransaction,
  scope: ExecutionScope,
  selection: LedgerSelection,
  done: (j: IntentJournal) => void,
  fail: (error: unknown) => void,
) {
  const key = executionScopeKey(scope);
  const meta = tx.objectStore('scopes').get(key);
  const store = tx.objectStore('records');
  const request =
    selection === 'active'
      ? store.index('scopeActive').getAll(IDBKeyRange.only([key, 1]))
      : selection === 'none'
        ? null
        : 'batch' in selection
          ? store.index('batch').getAll([key, selection.batch])
          : store.get(keyFor(scope, selection.kind, selection.id));
  let ready = 0;
  const finish = () => {
    if (++ready !== (request ? 2 : 1)) return;
    const m =
      meta.result === undefined ? { key, scope, lastNonce: 0 } : metaSchema.parse(meta.result);
    if (m.key !== key || m.scope.account !== scope.account)
      throw new Error('STORAGE_SCOPE_MISMATCH');
    const raw: LedgerRecord[] = !request
      ? []
      : selection === 'active' || (typeof selection === 'object' && 'batch' in selection)
        ? request.result
        : request.result
          ? [request.result]
          : [];
    done(
      journalSchema.parse({
        ...newJournal(scope),
        lastNonce: m.lastNonce,
        intents: raw.filter((r) => r.kind === 'intent').map((r) => r.data),
        cancels: raw.filter((r) => r.kind === 'cancel').map((r) => r.data),
      }),
    );
  };
  const safely = () => {
    try {
      finish();
    } catch (error) {
      fail(error);
      tx.abort();
    }
  };
  meta.onsuccess = safely;
  if (request) request.onsuccess = safely;
}

/** Only changed records are written; nonce, work reservation and audit event share the transaction. */
export function persistSelection(tx: IDBTransaction, old: IntentJournal, next: IntentJournal) {
  tx.objectStore('scopes').put({
    key: executionScopeKey(next.scope),
    scope: next.scope,
    lastNonce: next.lastNonce,
  });
  for (const kind of ['intent', 'cancel'] as const) {
    const before = new Map(
      (kind === 'intent' ? old.intents : old.cancels).map((r) => [
        'clientIntentId' in r ? r.clientIntentId : r.id,
        r,
      ]),
    );
    for (const data of kind === 'intent' ? next.intents : next.cancels) {
      const id = 'clientIntentId' in data ? data.clientIntentId : data.id;
      if (JSON.stringify(before.get(id)) !== JSON.stringify(data))
        writeRecord(tx, ledgerRecord(next.scope, kind, data), false, !before.has(id));
    }
  }
}

export function readSnapshot(
  db: IDBDatabase,
  account: string,
  scope?: ExecutionScope,
  extraOids: readonly number[] = [],
): Promise<IntentJournal[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['scopes', 'records'], 'readonly');
    let failure: unknown;
    const meta = tx.objectStore('scopes').index('account').getAll(account);
    const records = new Map<string, LedgerRecord>();
    for (const oid of new Set(extraOids)) {
      if (!Number.isSafeInteger(oid) || oid < 0) {
        tx.abort();
        break;
      }
      const request = tx.objectStore('records').index('oid').getAll([account, oid]);
      request.onsuccess = () => {
        for (const row of request.result as LedgerRecord[]) records.set(row.key, row);
      };
    }
    const index = tx.objectStore('records').index(scope ? 'scopeActive' : 'accountActive');
    const identity = scope ? executionScopeKey(scope) : account;
    const active = index.getAll(IDBKeyRange.only([identity, 1]));
    active.onsuccess = () => {
      for (const row of active.result as LedgerRecord[]) records.set(row.key, row);
    };
    const recent = tx
      .objectStore('records')
      .index(scope ? 'scopeTime' : 'accountTime')
      .openCursor(
        IDBKeyRange.bound([identity, 0, ''], [identity, Number.MAX_SAFE_INTEGER, '\uffff']),
        'prev',
      );
    let count = 0;
    recent.onsuccess = () => {
      const cursor = recent.result;
      if (!cursor) return;
      const row = cursor.value as LedgerRecord;
      records.set(row.key, row);
      if (++count < 100) cursor.continue();
    };
    tx.oncomplete = () => {
      try {
        const metas = (meta.result as unknown[]).map((m) => metaSchema.parse(m));
        if (
          scope &&
          metas.some((m) => m.key === executionScopeKey(scope) && m.scope.account !== scope.account)
        )
          throw new Error('STORAGE_SCOPE_MISMATCH');
        resolve(
          metas
            .filter((m) => !scope || m.key === executionScopeKey(scope))
            .map((m) => {
              const rows = [...records.values()]
                .filter((r) => r.scopeKey === m.key)
                .sort((a, b) => a.time - b.time || a.nonce - b.nonce);
              return journalSchema.parse({
                version: 1,
                scope: m.scope,
                lastNonce: m.lastNonce,
                intents: rows.filter((r) => r.kind === 'intent').map((r) => r.data),
                cancels: rows.filter((r) => r.kind === 'cancel').map((r) => r.data),
              });
            }),
        );
      } catch (e) {
        reject(e);
      }
    };
    tx.onerror = () => {
      failure = new Error('STORAGE_READ_FAILED');
    };
    tx.onabort = () => reject(failure ?? new Error('STORAGE_READ_FAILED'));
  });
}

export function readArchive(
  db: IDBDatabase,
  account: string,
  after: ArchiveCursor | null = null,
  limit = 50,
): Promise<ArchivePage> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200 || (after && after[0] !== account))
    throw new Error('INVALID_ARCHIVE_CURSOR');
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readonly');
    const range = IDBKeyRange.bound(
      [account, 0, ''],
      after ?? [account, Number.MAX_SAFE_INTEGER, '\uffff'],
      false,
      !!after,
    );
    const req = tx.objectStore('records').index('accountTime').openCursor(range, 'prev');
    const records: LedgerRecord[] = [];
    let cursor: ArchiveCursor | null = null;
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      if (records.length === limit) {
        const last = records.at(-1)!;
        cursor = [account, last.time, last.key];
        return;
      }
      const row = c.value as LedgerRecord;
      if (row.account !== account) {
        tx.abort();
        return;
      }
      try {
        row.data =
          row.kind === 'intent' ? intentSchema.parse(row.data) : cancelRecordSchema.parse(row.data);
      } catch {
        tx.abort();
        return;
      }
      records.push(row);
      c.continue();
    };
    tx.oncomplete = () => resolve({ records, cursor });
    tx.onabort = () => reject(new Error('STORAGE_READ_FAILED'));
    tx.onerror = () => reject(new Error('STORAGE_READ_FAILED'));
  });
}
