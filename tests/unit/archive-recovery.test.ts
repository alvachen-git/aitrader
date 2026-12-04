import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionTrading } from '../../packages/execution-client/src/trading';
import { RecoverySession } from '../../packages/execution-client/src/recovery-reader';
import { TestnetRecoveryTransport } from '../../packages/execution-client/src/http';
import { workSchema } from '../../packages/execution-client/src/execution-work';
import {
  newJournal,
  prepareIntent,
  markDispatchStarted,
  type PendingIntent,
  type CancelRecord,
} from '../../packages/execution-domain/src';
import { scope, seed } from '../helpers/execution';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('a newly confirmed cancellation promptly schedules its recently checked original intent', async () => {
  vi.stubGlobal('navigator', {
    locks: {
      request: async (_key: string, _options: unknown, fn: (lock: object) => unknown) => fn({}),
    },
  });
  const service = new ExecutionTrading({
    account: scope.account,
    chainId: '0x38',
    walletId: 'synthetic',
    isCurrent: () => true,
    onInvalidate: () => () => undefined,
    provider: {
      request: async () => {
        throw new Error('No wallet write expected');
      },
    },
  });
  const now = Date.now();
  const intent: PendingIntent = {
    ...markDispatchStarted(
      prepareIntent(newJournal(scope), seed, now, new Uint8Array(32)).intent,
      now,
    ),
    phase: 'open',
    oid: 37,
  };
  let cancel: CancelRecord | undefined;
  vi.spyOn(service.journal, 'all').mockImplementation(async () => [
    {
      ...newJournal(scope),
      intents: [intent],
      cancels: cancel ? [cancel] : [],
    },
  ]);
  vi.spyOn(service.journal, 'work').mockResolvedValue([]);
  vi.spyOn(service.journal, 'cancelRecord').mockImplementation(async () => cancel);
  vi.spyOn(service.journal, 'updateCancel').mockImplementation(
    async (_scope, _id, phase, reason) => {
      cancel = { ...cancel!, phase, reason };
      return cancel;
    },
  );
  const recover = vi.spyOn(RecoverySession.prototype, 'recover').mockResolvedValue(intent);
  vi.spyOn(TestnetRecoveryTransport.prototype, 'request').mockResolvedValue({
    network: 'testnet',
    endpoint: 'https://api.hyperliquid-testnet.xyz/info',
    request: { type: 'orderStatus', user: scope.account, oid: 37 },
    startedAtMs: now,
    receivedAtMs: now,
    data: {
      status: 'order',
      order: {
        status: 'canceled',
        statusTimestamp: now,
        order: {
          coin: 'BTC',
          side: 'B',
          limitPx: '60000',
          sz: '1',
          origSz: '1',
          oid: 37,
          timestamp: now,
        },
      },
    },
  });
  try {
    await service.recoverAll({ automatic: true });
    recover.mockClear();
    cancel = {
      id: 'intent_' + 'b'.repeat(32),
      reference: seed.reference,
      oid: 37,
      nonce: now + 1,
      createdAtMs: now,
      phase: 'unknown',
      reason: 'RESULT_UNKNOWN',
    };
    await expect(service.recoverAll({ automatic: true })).resolves.toMatchObject({
      complete: false,
      more: true,
      retryAfterMs: 250,
    });
    expect(recover).not.toHaveBeenCalled();
    expect(cancel.phase).toBe('canceled');
    await service.recoverAll({ automatic: true });
    expect(recover).toHaveBeenCalledExactlyOnceWith(intent.clientIntentId);
  } finally {
    service.close();
  }
});
it('reconnect skips fully reconciled archive rows but a new report rechecks the named archived order', async () => {
  vi.stubGlobal('navigator', {
    locks: {
      request: async (_key: string, _options: unknown, fn: (lock: object) => unknown) => fn({}),
    },
  });
  const service = new ExecutionTrading({
    account: scope.account,
    chainId: '0x38',
    walletId: 'synthetic',
    isCurrent: () => true,
    onInvalidate: () => () => undefined,
    provider: {
      request: async () => {
        throw new Error('No wallet write expected');
      },
    },
  });
  const base = markDispatchStarted(
    prepareIntent(newJournal(scope), seed, Date.now(), new Uint8Array(32)).intent,
    Date.now(),
  );
  const rows: PendingIntent[] = Array.from({ length: 100 }, (_, n) => ({
    ...base,
    clientIntentId: 'intent_' + n.toString(16).padStart(32, '0'),
    oid: n + 1,
    phase: 'canceled',
    reason: 'ORDER_CANCELED',
  }));
  const all = vi
    .spyOn(service.journal, 'all')
    .mockResolvedValue([{ ...newJournal(scope), intents: rows }]);
  const work = vi.spyOn(service.journal, 'work').mockResolvedValue([]);
  const recover = vi.spyOn(RecoverySession.prototype, 'recover').mockResolvedValue(rows[36]!);
  try {
    await expect(service.recoverAll()).resolves.toEqual({ complete: true, more: false });
    expect(recover).not.toHaveBeenCalled();
    await service.recoverAll({ request: { orderIds: [37], force: false } });
    expect(all).toHaveBeenCalledWith(scope.account, [37]);
    expect(recover).toHaveBeenCalledExactlyOnceWith(rows[36]!.clientIntentId);
    recover.mockClear();
    work.mockResolvedValueOnce([
      workSchema.parse({
        id: crypto.randomUUID(),
        owner: crypto.randomUUID(),
        scope,
        kind: 'cancel',
        coin: 'BTC',
        pool: 'cancel',
        amount: '0',
        oid: 37,
        state: 'checking',
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        activeUntil: Date.now() + 10_000,
      }),
    ]);
    await expect(
      service.recoverAll({ automatic: true, request: { orderIds: [37], force: false } }),
    ).resolves.toEqual({ complete: false, more: true, retryAfterMs: 250 });
    expect(recover).not.toHaveBeenCalled();
    await service.recoverAll({ automatic: true, request: { orderIds: [], force: false } });
    expect(all).toHaveBeenCalledWith(scope.account, [37]);
    expect(recover).toHaveBeenCalledExactlyOnceWith(rows[36]!.clientIntentId);
  } finally {
    service.close();
  }
});
