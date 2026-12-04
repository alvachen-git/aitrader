import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import type { createBudgetedSocket } from '../../packages/execution-client/src/socket-budget';
import type { BrowserIntentJournal } from '../../packages/execution-client/src/journal';
import type { BrowserRateBudget } from '../../packages/execution-client/src/rate-budget';
import type { ExecutionQueue } from '../../packages/execution-client/src/execution-queue';
import type { workSchema } from '../../packages/execution-client/src/execution-work';
import {
  newJournal,
  prepareIntent,
  markDispatchStarted,
  executionScopeKey,
} from '../../packages/execution-domain/src';
import { scope, seed } from '../helpers/execution';

// Bundle the real journal/coordinator for a browser-only test harness. No production test hooks.
const require = createRequire(import.meta.url);
const { buildSync } = createRequire(require.resolve('tsx'))('esbuild') as {
  buildSync(options: Record<string, unknown>): { outputFiles: { text: string }[] };
};
const bundle = buildSync({
  stdin: {
    contents: `import { BrowserIntentJournal } from './packages/execution-client/src/journal';
    import { ExecutionQueue } from './packages/execution-client/src/execution-queue';
    import { workSchema } from './packages/execution-client/src/execution-work';
    import { BrowserRateBudget } from './packages/execution-client/src/rate-budget';
    import { createBudgetedSocket } from './packages/execution-client/src/socket-budget';
    window.executionHarness = { BrowserIntentJournal, ExecutionQueue, workSchema, BrowserRateBudget, createBudgetedSocket };
    window.budgetSockets = [];`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  tsconfig: 'tsconfig.json',
}).outputFiles[0]!.text;
declare global {
  interface Window {
    budgetSockets: WebSocket[];
    executionHarness: {
      createBudgetedSocket: typeof createBudgetedSocket;
      BrowserIntentJournal: typeof BrowserIntentJournal;
      BrowserRateBudget: typeof BrowserRateBudget;
      ExecutionQueue: typeof ExecutionQueue;
      workSchema: typeof workSchema;
    };
  }
}
async function harness(page: Page) {
  await page.route('https://**/*', (r) => r.abort());
  await page.goto('/recovery-lab');
  await page.addScriptTag({ content: bundle });
}
test('version 1 migration preserves unknown intents, signer scope and nonce high-water', async ({
  page,
}) => {
  await harness(page);
  const prepared = prepareIntent(newJournal(scope), seed, Date.now(), new Uint8Array(32));
  const old = { ...prepared.journal, intents: [markDispatchStarted(prepared.intent, Date.now())] };
  const result = await page.evaluate(
    async ({ old, key }) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open('stockperp-testnet-execution-v1', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('signers');
        r.onsuccess = () => resolve(r.result);
      });
      await new Promise<void>((resolve) => {
        const tx = db.transaction('signers', 'readwrite');
        tx.objectStore('signers').put(old, key);
        tx.oncomplete = () => resolve();
      });
      db.close();
      const journal = new window.executionHarness.BrowserIntentJournal();
      const restored = await journal.read(old.scope);
      const nonce = await journal.reserveNonce(old.scope, old.lastNonce);
      return {
        restored,
        nonce,
        work: await journal.work(old.scope.account),
        databases: await indexedDB.databases(),
      };
    },
    { old, key: executionScopeKey(scope) },
  );
  expect(result.restored).toEqual(old);
  expect(result.nonce).toBe(old.lastNonce + 1);
  expect(result.work).toEqual([]);
  expect(result.databases.find((d) => d.name === 'stockperp-testnet-execution-v1')?.version).toBe(
    4,
  );
});

test('two real tabs cannot reserve the same unified funds through different signers or markets', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await harness(page);
  await harness(other);
  async function reserve(target: Page, coin: string, signer: string) {
    return target.evaluate(
      async ({ scope, coin, signer }) => {
        const { BrowserIntentJournal, workSchema } = window.executionHarness;
        const journal = new BrowserIntentJournal();
        const now = Date.now();
        const work = workSchema.parse({
          id: crypto.randomUUID(),
          owner: crypto.randomUUID(),
          scope: { ...scope, signer },
          kind: 'order',
          coin,
          pool: 'unified:USDC',
          amount: '60.000001',
          state: 'queued',
          createdAt: now,
          expiresAt: now + 15000,
        });
        try {
          await journal.reserveWork(work, '100', now);
          return 'reserved';
        } catch (e) {
          return (e as Error).message;
        }
      },
      { scope, coin, signer },
    );
  }
  const results = await Promise.all([
    reserve(page, 'BTC', scope.signer),
    reserve(other, 'xyz:NVDA', '0x' + '2'.repeat(40)),
  ]);
  expect(results.sort()).toEqual(['FUNDS_RESERVED', 'reserved']);
  const budgets = await Promise.all(
    [page, other].map((p) =>
      p.evaluate(async (account) => {
        const journal = new window.executionHarness.BrowserIntentJournal();
        return journal.budget(account, 'unified:USDC', '100', Date.now());
      }, scope.account),
    ),
  );
  expect(budgets).toEqual([
    { reserved: '60.000001', available: '39.999999' },
    { reserved: '60.000001', available: '39.999999' },
  ]);
});

test('removal fences a prepared intent; sent unknown work keeps collateral after expiry and stale leases cannot dispatch', async ({
  page,
}) => {
  await harness(page);
  const result = await page.evaluate(
    async ({ scope, seed }) => {
      const { BrowserIntentJournal, workSchema } = window.executionHarness;
      const journal = new BrowserIntentJournal();
      const make = () =>
        workSchema.parse({
          id: crypto.randomUUID(),
          owner: crypto.randomUUID(),
          scope,
          kind: 'order',
          coin: 'BTC',
          pool: 'standard::USDC',
          amount: '12',
          state: 'queued',
          createdAt: Date.now(),
          expiresAt: Date.now() + 15000,
        });
      const a = make();
      await journal.reserveWork(a, '100', Date.now());
      await journal.claimWork(scope.account, a.id);
      const first = await journal.prepareReserved(seed, a.id, '12', '100', Date.now());
      await journal.stopWork(scope.account, a.id);
      let fenced = '';
      try {
        await journal.markDispatch(scope, first.clientIntentId);
      } catch (e) {
        fenced = (e as Error).message;
      }
      await journal.abandon(scope, first.clientIntentId);
      const b = make();
      await journal.reserveWork(b, '100', Date.now());
      await journal.claimWork(scope.account, b.id);
      const second = await journal.prepareReserved(seed, b.id, '12', '100', Date.now());
      await journal.markDispatch(scope, second.clientIntentId);
      await new Promise<void>((resolve) => {
        const r = indexedDB.open(journal.name);
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction('work', 'readwrite'),
            store = tx.objectStore('work'),
            read = store.get(b.id);
          read.onsuccess = () =>
            store.put({ ...read.result, activeUntil: Date.now() - 1, expiresAt: Date.now() - 1 });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      });
      let lease = '';
      try {
        await journal.dispatchDeadline(scope.account, b.id);
      } catch (e) {
        lease = (e as Error).message;
      }
      await journal.finishWork(scope.account, b.id);
      return {
        fenced,
        lease,
        work: await journal.work(scope.account),
        intents: (await journal.read(scope)).intents,
      };
    },
    { scope, seed },
  );
  expect(result.fenced).toBe('QUEUE_REMOVED');
  expect(result.lease).toBe('QUEUE_EXPIRED');
  expect(result.work.map((w) => w.state).sort()).toEqual(['released', 'unknown']);
  expect(result.work.find((w) => w.state === 'unknown')?.amount).toBe('12');
  expect(result.intents.map((i) => i.phase)).toEqual(['abandoned', 'unknown']);
  expect(new Set(result.intents.map((i) => i.nonce)).size).toBe(2);
});

test('real queue dispatches cancellations past blocked openings, expires queued consent, and close discards unsent jobs', async ({
  page,
}) => {
  await harness(page);
  const result = await page.evaluate(async (scope) => {
    const { BrowserIntentJournal, ExecutionQueue, workSchema } = window.executionHarness;
    const journal = new BrowserIntentJournal(),
      queue = new ExecutionQueue(journal, scope.account);
    const ran: string[] = [],
      pending: Promise<unknown>[] = [];
    const enqueue = (label: string, kind: 'order' | 'cancel' = 'order', ttl = 15000) => {
      const w = workSchema.parse({
        id: crypto.randomUUID(),
        owner: queue.owner,
        scope,
        kind,
        coin: 'BTC',
        pool: 'standard::USDC',
        amount: kind === 'cancel' ? '0' : '12',
        oid: kind === 'cancel' ? 7 : null,
        state: 'queued',
        createdAt: Date.now(),
        expiresAt: Date.now() + ttl,
      });
      pending.push(
        queue
          .enqueue(w, '1000', Date.now(), async (signal) => {
            ran.push(label);
            if (kind === 'cancel') return label;
            await new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true }),
            );
            return label;
          })
          .catch((e: Error) => e.message),
      );
      return w;
    };
    const waitFor = async (predicate: () => boolean) => {
      for (let i = 0; i < 200 && !predicate(); i++) await new Promise((r) => setTimeout(r, 10));
      if (!predicate()) throw new Error('HARNESS_TIMEOUT');
    };
    enqueue('a');
    await waitFor(() => ran.includes('a'));
    enqueue('b');
    await waitFor(() => ran.includes('b'));
    enqueue('expired', 'order', 100);
    enqueue('later');
    enqueue('cancel', 'cancel');
    await waitFor(() => ran.includes('cancel'));
    await new Promise((r) => setTimeout(r, 250));
    queue.close();
    const outcomes = await Promise.all(pending);
    for (
      let i = 0;
      i < 100 && (await journal.work(scope.account)).some((w) => w.state !== 'released');
      i++
    )
      await new Promise((r) => setTimeout(r, 10));
    return { ran, outcomes, rows: await journal.work(scope.account) };
  }, scope);
  expect(result.ran).toEqual(['a', 'b', 'cancel']);
  expect(result.outcomes).toEqual(['a', 'b', 'QUEUE_EXPIRED', 'SIGNING_CONTEXT_CHANGED', 'cancel']);
  expect(result.rows.every((w) => w.state === 'released')).toBe(true);
});

test('indexed migration retains original backup, passes 500 historical records, pages every record and writes only the changed order', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await harness(page);
  const base = prepareIntent(newJournal(scope), seed, Date.now() - 10_000, new Uint8Array(32));
  const result = await page.evaluate(
    async ({ scope, seed, base, key }) => {
      const start = Date.now() - 5000;
      const intents = Array.from({ length: 500 }, (_, n) => ({
        ...base.intent,
        clientIntentId: 'intent_' + n.toString(16).padStart(32, '0'),
        cloid: '0x' + n.toString(16).padStart(32, '0'),
        nonce: start + n,
        phase: 'abandoned',
        reason: 'LOCAL_ONLY_ABANDONED',
        updatedAtMs: base.intent.createdAtMs + n,
      }));
      const old = { ...base.journal, lastNonce: start + 499, intents };
      const raw = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open('stockperp-testnet-execution-v1', 2);
        r.onupgradeneeded = () => {
          r.result.createObjectStore('signers');
          r.result
            .createObjectStore('work', { keyPath: 'id' })
            .createIndex('account', 'scope.account');
        };
        r.onsuccess = () => resolve(r.result);
      });
      await new Promise<void>((resolve) => {
        const tx = raw.transaction('signers', 'readwrite');
        tx.objectStore('signers').put(old, key);
        tx.oncomplete = () => resolve();
      });
      raw.close();
      const journal = new window.executionHarness.BrowserIntentJournal();
      await journal.read(scope);
      const times: number[] = [];
      // Actual journal operations across the previous lifetime cap, no synthetic trade traffic.
      for (let n = 0; n < 1500; n++) {
        const at = performance.now();
        const i = await journal.prepare(seed);
        await journal.abandon(scope, i.clientIntentId);
        times.push(performance.now() - at);
      }
      const open = await journal.prepare(seed);
      await journal.markDispatch(scope, open.clientIntentId);
      const snapshot = await journal.read(scope);
      for (let n = 0; n < 600; n++) {
        const c = await journal.prepareCancel(scope, seed.reference, 100000 + n);
        await journal.updateCancel(scope, c.id, 'canceled', 'ORDER_CANCELED');
      }
      const pages: string[] = [];
      let cursor: [string, number, string] | null = null;
      do {
        const page = await journal.archive(scope.account, cursor, 37);
        pages.push(...page.records.map((r) => r.key));
        cursor = page.cursor;
      } while (cursor);
      const backup = await new Promise<unknown>((resolve) => {
        const r = indexedDB.open(journal.name);
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction('signers', 'readonly'),
            q = tx.objectStore('signers').get(key);
          q.onsuccess = () => resolve(q.result);
          tx.oncomplete = () => db.close();
        };
      });
      // Simulate a failed audit write: nonce and intent must also roll back atomically.
      const before = await journal.read(scope);
      const original = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (...args: Parameters<IDBObjectStore['add']>) {
        if (this.name === 'events') throw new DOMException('quota', 'QuotaExceededError');
        return original.apply(this, args);
      };
      let aborted = false;
      try {
        await journal.prepare({ ...seed, draft: { ...seed.draft, reduceOnly: true } });
      } catch {
        aborted = true;
      } finally {
        IDBObjectStore.prototype.add = original;
      }
      const after = await journal.read(scope);
      return {
        backupPreserved: JSON.stringify(backup) === JSON.stringify(old),
        pages: pages.length,
        unique: new Set(pages).size,
        recent: snapshot.intents.length,
        unknown: snapshot.intents.filter((i) => i.phase === 'unknown').length,
        aborted,
        unchanged:
          before.lastNonce === after.lastNonce &&
          JSON.stringify(before.intents) === JSON.stringify(after.intents),
        times,
      };
    },
    { scope, seed, base, key: executionScopeKey(scope) },
  );
  expect(result.backupPreserved).toBe(true);
  expect(result.pages).toBe(2601);
  expect(result.unique).toBe(2601);
  expect(result.recent).toBe(100);
  expect(result.unknown).toBe(1);
  expect(result.aborted).toBe(true);
  expect(result.unchanged).toBe(true);
  const samples = result.times.sort((a, b) => a - b);
  const probe = {
    synthetic: true,
    capturedAt: new Date().toISOString(),
    migrated: 500,
    newOrderIntents: 1501,
    cancellations: 600,
    uniqueRecords: result.unique,
    backupPreserved: result.backupPreserved,
    atomicRollback: result.unchanged,
    localPrepareAndAbandonMs: {
      samples: samples.length,
      p50: samples[749],
      p95: samples[1424],
      p99: samples[1484],
    },
    note: 'Local Chromium IndexedDB operations only; not signed exchange throughput.',
  };
  await writeFile(
    'docs/qa/indexed-execution-v1/storage-probe.json',
    JSON.stringify(probe, null, 2) + '\n',
  );
  console.log('indexed-journal-local-probe', probe.localPrepareAndAbandonMs);
});

test('corrupt legacy migration rolls back with source records intact', async ({ page }) => {
  await harness(page);
  const result = await page.evaluate(
    async ({ scope, key }) => {
      const name = 'stockperp-testnet-execution-v1';
      const old = { version: 1, scope, lastNonce: 0, intents: [{ corrupt: true }] };
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open(name, 1);
        r.onupgradeneeded = () => r.result.createObjectStore('signers');
        r.onsuccess = () => resolve(r.result);
      });
      await new Promise<void>((resolve) => {
        const tx = db.transaction('signers', 'readwrite');
        tx.objectStore('signers').put(old, key);
        tx.oncomplete = () => resolve();
      });
      db.close();
      let failed = false;
      try {
        await new window.executionHarness.BrowserIntentJournal().read(scope);
      } catch {
        failed = true;
      }
      const saved = await new Promise<{ version: number; intact: boolean; stores: string[] }>(
        (resolve) => {
          const r = indexedDB.open(name);
          r.onsuccess = () => {
            const d = r.result,
              tx = d.transaction('signers', 'readonly'),
              q = tx.objectStore('signers').get(key);
            q.onsuccess = () =>
              resolve({
                version: d.version,
                intact: JSON.stringify(q.result) === JSON.stringify(old),
                stores: Array.from(d.objectStoreNames),
              });
            tx.oncomplete = () => d.close();
          };
        },
      );
      return { failed, ...saved };
    },
    { scope, key: executionScopeKey(scope) },
  );
  expect(result).toEqual({ failed: true, version: 1, intact: true, stores: ['signers'] });
});

test('same-account quota is shared across tabs and normal-action backoff leaves the cancellation lane available', async ({
  page,
  context,
}) => {
  await harness(page);
  const other = await context.newPage();
  await harness(other);
  await page.evaluate(async (account) => {
    await new window.executionHarness.BrowserRateBudget().quota(account, {
      nRequestsUsed: 0,
      nRequestsCap: 10000,
      nRequestsSurplus: 0,
    });
  }, scope.account);
  const take = (p: Page) =>
    p.evaluate(async (account) => {
      const rate = new window.executionHarness.BrowserRateBudget();
      return Promise.all(
        Array.from({ length: 4 }, async () => {
          try {
            await rate.action(account, false, Date.now() + 200);
            return true;
          } catch {
            return false;
          }
        }),
      );
    }, scope.account);
  const accepted = (await Promise.all([take(page), take(other)])).flat();
  expect(accepted.filter(Boolean)).toHaveLength(6);
  const result = await page.evaluate(async (account) => {
    const rate = new window.executionHarness.BrowserRateBudget();
    await rate.penalize(account, 60_000);
    let ordinary = false;
    try {
      await rate.action(account, false, Date.now() + 100);
    } catch {
      ordinary = true;
    }
    const at = performance.now();
    await rate.action(account, true, Date.now() + 1000);
    const cancelMs = performance.now() - at;
    const controller = new AbortController();
    const pending = rate.action(account, false, Date.now() + 10000, controller.signal).then(
      () => false,
      () => true,
    );
    controller.abort();
    return { ordinary, cancelMs, aborted: await pending };
  }, scope.account);
  expect(result.ordinary).toBe(true);
  expect(result.aborted).toBe(true);
  expect(result.cancelMs).toBeLessThan(800);
});

test('HTTP budget survives reload, sheds background reads, reserves cancellation headroom and honors global backoff', async ({
  page,
}) => {
  await harness(page);
  await page.evaluate(async () => {
    await new window.executionHarness.BrowserRateBudget().read(1000, 'normal');
  });
  await page.reload();
  await harness(page);
  const result = await page.evaluate(async (account) => {
    const rate = new window.executionHarness.BrowserRateBudget();
    let shed = false,
      globallyBlocked = false;
    const at = performance.now();
    try {
      await rate.read(20, 'background');
    } catch {
      shed = true;
    }
    const shedMs = performance.now() - at;
    const id = await rate.read(150, 'cancel');
    await rate.settle(id, 2);
    await rate.read(40, 'normal');
    await rate.penalize(undefined, 60_000);
    try {
      await rate.action(account, true, Date.now() + 100);
    } catch {
      globallyBlocked = true;
    }
    return { shed, shedMs, globallyBlocked };
  }, scope.account);
  expect(result.shed).toBe(true);
  expect(result.shedMs).toBeLessThan(500);
  expect(result.globallyBlocked).toBe(true);
});

test('batch reservations, dispatch and rollback are atomic; partial receipts retain unknown risk', async ({
  page,
}) => {
  await harness(page);
  const result = await page.evaluate(
    async ({ scope, seed }) => {
      const { BrowserIntentJournal, workSchema } = window.executionHarness,
        j = new BrowserIntentJournal();
      const now = Date.now(),
        id = crypto.randomUUID(),
        owner = crypto.randomUUID();
      const inputs = [0, 1, 2].map((index) =>
        workSchema.parse({
          id: crypto.randomUUID(),
          owner,
          scope,
          batch: { id, index, count: 3 },
          kind: 'order',
          coin: 'BTC',
          pool: 'unified:USDC',
          amount: '12',
          createdAt: now,
          expiresAt: now + 15000,
          state: 'queued',
        }),
      );
      let rejected = false;
      try {
        await j.reserveBatchWork(inputs, '35', now);
      } catch {
        rejected = true;
      }
      const afterFailure = await j.work(scope.account);
      await j.reserveBatchWork(inputs, '36', now);
      await j.claimWork(scope.account, inputs[0]!.id);
      const intents = await j.prepareBatchReserved(
        [seed, seed, seed],
        inputs.map((w) => w.id),
        ['12', '12', '12'],
        '36',
        Date.now(),
      );
      await j.batchDispatch(scope, id);
      const dispatched = await j.work(scope.account);
      await j.batchResponse(scope, id, 'order', {
        status: 'ok',
        response: {
          type: 'order',
          data: {
            statuses: [
              { resting: { oid: 7 } },
              { error: 'synthetic' },
              { resting: { oid: 8, cloid: '0x' + 'f'.repeat(32) } },
            ],
          },
        },
      });
      await j.finishWork(scope.account, inputs[0]!.id);
      const read = await new BrowserIntentJournal().batchRecords(scope, id),
        before = await j.work(scope.account);
      await j.reconcileFunds(scope.account, 'unified:USDC', '', Date.now() + 1, [7]);
      return {
        rejected,
        afterFailure,
        intents,
        dispatched,
        read,
        before,
        after: await j.work(scope.account),
      };
    },
    { scope, seed },
  );
  expect(result.rejected).toBe(true);
  expect(result.afterFailure).toHaveLength(0);
  expect(new Set(result.intents.map((i) => i.nonce)).size).toBe(1);
  expect(result.dispatched.every((w) => w.state === 'sending')).toBe(true);
  expect(result.read.intents.map((i) => i.phase)).toEqual(['open', 'rejected', 'unknown']);
  expect(result.before.map((w) => w.state).sort()).toEqual(['released', 'settling', 'unknown']);
  expect(result.after.filter((w) => w.state === 'unknown')).toHaveLength(1);
  expect(result.after.filter((w) => w.state === 'released')).toHaveLength(2);
});

test('version 3 indexed records migrate without losing unknown orders or the nonce uniqueness constraint', async ({
  page,
}) => {
  await harness(page);
  const prepared = prepareIntent(newJournal(scope), seed, Date.now(), new Uint8Array(32));
  const intent = markDispatchStarted(prepared.intent, Date.now());
  const result = await page.evaluate(
    async ({ scope, intent, key }) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open('stockperp-testnet-execution-v1', 3);
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore('signers');
          d.createObjectStore('work', { keyPath: 'id' }).createIndex('account', 'scope.account');
          const scopes = d.createObjectStore('scopes', { keyPath: 'key' });
          scopes.createIndex('account', 'scope.account');
          const records = d.createObjectStore('records', { keyPath: 'key' });
          for (const [name, fields] of Object.entries({
            scopeActive: ['scopeKey', 'active'],
            accountActive: ['account', 'active'],
            accountTime: ['account', 'time', 'key'],
            scopeTime: ['scopeKey', 'time', 'key'],
            oid: ['account', 'oid'],
            nonce: ['scopeKey', 'nonce'],
            cloid: ['scopeKey', 'cloid'],
          }))
            records.createIndex(name, fields, { unique: ['nonce', 'cloid'].includes(name) });
          const events = d.createObjectStore('events', {
            keyPath: 'sequence',
            autoIncrement: true,
          });
          events.createIndex('record', 'recordKey');
          events.createIndex('account', 'account');
        };
        r.onsuccess = () => resolve(r.result);
      });
      await new Promise<void>((resolve) => {
        const tx = db.transaction(['scopes', 'records'], 'readwrite');
        tx.objectStore('scopes').put({ key, scope, lastNonce: intent.nonce });
        tx.objectStore('records').put({
          key: `${key}:intent:${intent.clientIntentId}`,
          scopeKey: key,
          account: scope.account,
          kind: 'intent',
          id: intent.clientIntentId,
          nonce: intent.nonce,
          active: 1,
          time: intent.updatedAtMs,
          cloid: intent.cloid,
          data: intent,
        });
        tx.oncomplete = () => resolve();
      });
      db.close();
      const j = new window.executionHarness.BrowserIntentJournal();
      const rows = await j.read(scope);
      const upgraded = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open(j.name);
        r.onsuccess = () => resolve(r.result);
      });
      const index = upgraded.transaction('records').objectStore('records').index('nonce'),
        version = upgraded.version;
      const info = { keyPath: index.keyPath, unique: index.unique };
      upgraded.close();
      return { rows, version, info, next: await j.reserveNonce(scope, intent.nonce) };
    },
    { scope, intent, key: executionScopeKey(scope) },
  );
  expect(result.rows.intents[0]).toEqual(intent);
  expect(result.next).toBe(intent.nonce + 1);
  expect(result.version).toBe(4);
  expect(result.info).toEqual({ keyPath: ['scopeKey', 'nonce', 'nonceIndex'], unique: true });
});

test('WebSocket admission shares connection and in-flight message budgets across real tabs', async ({
  page,
  context,
}) => {
  const second = await context.newPage();
  let connections = 0,
    messages = 0;
  for (const tab of [page, second]) {
    await tab.routeWebSocket('wss://api.hyperliquid-testnet.xyz/ws', (socket) => {
      connections++;
      socket.onMessage(() => {
        messages++;
      });
    });
    await harness(tab);
  }
  async function open(tab: Page) {
    return tab.evaluate(async () => {
      const socket = window.executionHarness.createBudgetedSocket(
        'wss://api.hyperliquid-testnet.xyz/ws',
      );
      window.budgetSockets.push(socket);
      return new Promise<string>((resolve) => {
        socket.addEventListener('open', () => resolve('open'));
        socket.addEventListener('close', () => resolve('closed'));
      });
    });
  }
  for (let n = 0; n < 8; n++) expect(await open(page)).toBe('open');
  expect(await open(second)).toBe('closed');
  expect(connections).toBe(8);
  await page.evaluate(() => {
    for (let id = 0; id < 80; id++)
      window.budgetSockets[0]!.send(
        JSON.stringify({
          method: 'post',
          id,
          request: { type: 'info', payload: { type: 'meta' } },
        }),
      );
  });
  await expect.poll(() => messages).toBe(80);
  await page.evaluate(() =>
    window.budgetSockets[1]!.send(
      JSON.stringify({
        method: 'post',
        id: 81,
        request: { type: 'info', payload: { type: 'meta' } },
      }),
    ),
  );
  await expect.poll(() => page.evaluate(() => window.budgetSockets[1]!.readyState)).toBe(3);
  expect(messages).toBe(80);
  expect(await open(second)).toBe('open');
  expect(connections).toBe(9);
  await second.close();
});
