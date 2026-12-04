import { afterEach, expect, it, vi } from 'vitest';
import {
  TESTNET_ENVIRONMENT,
  markDispatchStarted,
  newJournal,
  prepareIntent,
  type PendingIntent,
} from '../../packages/execution-domain/src';
import {
  BrowserIntentJournal,
  RecoverySession,
  TestnetRecoveryTransport,
  type RecoverySource,
} from '../../packages/execution-client/src';
import { scope, seed } from '../helpers/execution';
const now = 1800000000000;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function harness() {
  let current = markDispatchStarted(
    prepareIntent(newJournal(scope), seed, now, new Uint8Array(32)).intent,
    now,
  );
  const journal = {
    async startRecovery(_scope: unknown, _id: string, token: string) {
      current = { ...current, recoveryToken: token, revision: current.revision + 1 };
      return structuredClone(current);
    },
    async commitRecovery(
      _scope: unknown,
      _id: string,
      token: string,
      revision: number,
      fn: (i: PendingIntent) => PendingIntent,
    ) {
      if (current.recoveryToken === token && current.revision === revision) current = fn(current);
      return current;
    },
  } as unknown as BrowserIntentJournal;
  const calls: Record<string, unknown>[] = [];
  const response = (input: unknown, data: unknown) => ({
    network: 'testnet',
    endpoint: TESTNET_ENVIRONMENT.infoUrl,
    request: input,
    startedAtMs: now,
    receivedAtMs: now,
    data,
  });
  const source: RecoverySource = {
    async request(input) {
      const r = input as Record<string, unknown>;
      calls.push(r);
      return response(input, r.type === 'orderStatus' ? { status: 'unknownOid' } : []);
    },
  };
  vi.spyOn(Date, 'now').mockReturnValue(now + 1000);
  return { journal, source, calls, response, get: () => current };
}
it('queries cloid, exact DEX and inclusive fills window in sequence; never writes/retries', async () => {
  const h = harness();
  const result = await new RecoverySession(h.journal, scope, h.source).recover(
    h.get().clientIntentId,
  );
  expect(h.calls.map((r) => r.type)).toEqual([
    'orderStatus',
    'frontendOpenOrders',
    'userFillsByTime',
  ]);
  expect(h.calls[0]).toMatchObject({ oid: h.get().cloid, user: scope.account });
  expect(h.calls[1]).toMatchObject({ dex: '' });
  expect(h.calls[2]).toMatchObject({
    aggregateByTime: false,
    startTime: now - 120000,
    endTime: now + 1000,
  });
  expect(result.phase).toBe('unknown');
});
for (const kind of ['unfilled', 'formatted', 'partial', 'unknown', 'conflict'] as const)
  it(`only skips fill history when both order sources agree on zero fills: ${kind}`, async () => {
    const h = harness();
    const order = {
      coin: seed.reference.key.coin,
      oid: 7,
      cloid: h.get().cloid,
      side: seed.draft.side === 'buy' ? 'B' : 'A',
      limitPx: seed.draft.price,
      sz: kind === 'partial' ? '0.0001' : kind === 'formatted' ? '1.00' : seed.draft.quantity,
      origSz: seed.draft.quantity,
      timestamp: now,
    };
    const priorities: (string | undefined)[] = [];
    h.source.request = async (input, _signal, priority) => {
      priorities.push(priority);
      const r = input as Record<string, unknown>;
      h.calls.push(r);
      const data =
        r.type === 'orderStatus'
          ? kind === 'unknown'
            ? { status: 'unknownOid' }
            : { status: 'order', order: { order, status: 'open', statusTimestamp: now } }
          : r.type === 'frontendOpenOrders'
            ? [{ ...order, ...(kind === 'conflict' ? { sz: '0.0001' } : {}) }]
            : [];
      return h.response(input, data);
    };
    const result = await new RecoverySession(h.journal, scope, h.source).recover(
      h.get().clientIntentId,
    );
    const unfilled = kind === 'unfilled' || kind === 'formatted';
    expect(h.calls.some((r) => r.type === 'userFillsByTime')).toBe(!unfilled);
    if (unfilled) expect(result).toMatchObject({ phase: 'open', filledSize: '0' });
    if (kind === 'conflict') expect(result.phase).toBe('unknown');
    if (!unfilled) expect(priorities.at(-1)).toBe('normal');
    else expect(priorities).toEqual([undefined, 'normal']);
  });
it.each(['endpoint', 'network', 'request', 'time'])(
  'rejects mismatched source %s',
  async (field) => {
    const h = harness();
    const source: RecoverySource = {
      async request(input) {
        return {
          ...h.response(input, { status: 'unknownOid' }),
          ...{
            endpoint: { endpoint: 'https://api.hyperliquid.xyz/info' },
            network: { network: 'mainnet' },
            request: { request: { type: 'orderStatus', user: scope.account, oid: 999 } },
            time: { receivedAtMs: now + 99999 },
          }[field],
        };
      },
    };
    expect(
      (await new RecoverySession(h.journal, scope, source).recover(h.get().clientIntentId)).reason,
    ).toBe('RECOVERY_SOURCE_MISMATCH');
  },
);
it('query failure sanitizes raw error and preserves pending intent', async () => {
  const h = harness();
  const source: RecoverySource = {
    request: vi.fn().mockRejectedValue(new Error('sensitive raw response')),
  };
  const result = await new RecoverySession(h.journal, scope, source).recover(
    h.get().clientIntentId,
  );
  expect(result.reason).toBe('RECOVERY_QUERY_FAILED');
  expect(JSON.stringify(result)).not.toContain('sensitive');
  expect(source.request).toHaveBeenCalledTimes(1);
});
it.each(['none', 'partial', 'full', 'wrong-identity'])(
  'terminal recovery avoids the resting list but still verifies fills: %s',
  async (kind) => {
    const h = harness();
    h.source.request = async (input) => {
      const r = input as Record<string, unknown>;
      h.calls.push(r);
      const data =
        r.type === 'orderStatus'
          ? {
              status: 'order',
              order: {
                order: {
                  coin: kind === 'wrong-identity' ? 'ETH' : seed.reference.key.coin,
                  oid: 7,
                  cloid: h.get().cloid,
                  side: 'B',
                  limitPx: seed.draft.price,
                  sz: kind === 'partial' ? '0.6' : seed.draft.quantity,
                  origSz: seed.draft.quantity,
                  timestamp: now,
                },
                status: 'canceled',
                statusTimestamp: now,
              },
            }
          : r.type === 'userFillsByTime' && ['partial', 'full'].includes(kind)
            ? [
                {
                  coin: 'BTC',
                  oid: 7,
                  tid: 1,
                  time: now,
                  side: 'B',
                  px: seed.draft.price,
                  sz: kind === 'full' ? seed.draft.quantity : '0.4',
                  fee: '0.01',
                  feeToken: 'USDC',
                  crossed: false,
                  startPosition: '0',
                  dir: 'Open Long',
                  closedPnl: '0',
                  hash: 'synthetic',
                },
              ]
            : [];
      return h.response(input, data);
    };
    const result = await new RecoverySession(h.journal, scope, h.source).recover(
      h.get().clientIntentId,
    );
    expect(h.calls.some((r) => r.type === 'frontendOpenOrders')).toBe(kind === 'wrong-identity');
    expect(h.calls.some((r) => r.type === 'userFillsByTime')).toBe(true);
    expect(result.phase).toBe(
      kind === 'wrong-identity' ? 'unknown' : kind === 'full' ? 'filled' : 'canceled',
    );
    expect(result.filledSize).toBe(kind === 'partial' ? '0.4' : kind === 'full' ? '1' : '0');
    if (kind === 'partial' || kind === 'full') expect(result.fills[0]?.fee).toBe('0.01');
  },
);
it('disconnect ignores late response and makes no further queries or commits', async () => {
  const h = harness();
  let release!: (v: Awaited<ReturnType<RecoverySource['request']>>) => void;
  const source: RecoverySource = {
    request: vi.fn(
      (input: unknown) =>
        new Promise<Awaited<ReturnType<RecoverySource['request']>>>((resolve) => {
          release = () => resolve(h.response(input, { status: 'unknownOid' }));
        }),
    ),
  };
  const session = new RecoverySession(h.journal, scope, source),
    pending = session.recover(h.get().clientIntentId);
  await vi.waitFor(() => expect(source.request).toHaveBeenCalledTimes(1));
  session.close();
  release(h.response({}, {}));
  await expect(pending).rejects.toThrow();
  expect(h.get().reason).toBe('DISPATCH_RESULT_UNKNOWN');
});
it('a newer recovery generation wins over an older late result', async () => {
  const h = harness();
  let release!: () => void;
  const slow: RecoverySource = {
    async request(input) {
      if ((input as { type: string }).type === 'orderStatus')
        await new Promise<void>((r) => {
          release = r;
        });
      return h.response(
        input,
        (input as { type: string }).type === 'orderStatus' ? { status: 'unknownOid' } : [],
      );
    },
  };
  const older = new RecoverySession(h.journal, scope, slow).recover(h.get().clientIntentId);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const newer = await new RecoverySession(h.journal, scope, {
    request: async () => {
      throw new Error('timeout');
    },
  }).recover(h.get().clientIntentId);
  release();
  await older;
  expect(h.get().revision).toBe(newer.revision);
  expect(h.get().reason).toBe('RECOVERY_QUERY_FAILED');
});
it('pagination overlaps last timestamp and refuses saturated same-time page', async () => {
  const h = harness();
  const row = {
    coin: 'ETH',
    px: '1',
    sz: '1',
    side: 'B',
    time: now,
    startPosition: '0',
    dir: 'Open Long',
    closedPnl: '0',
    hash: 'synthetic',
    oid: 999,
    crossed: false,
    fee: '0',
    tid: 0,
    feeToken: 'USDC',
  };
  const source: RecoverySource = {
    async request(input) {
      const r = input as Record<string, unknown>;
      h.calls.push(r);
      return h.response(
        input,
        r.type === 'orderStatus'
          ? { status: 'unknownOid' }
          : r.type === 'frontendOpenOrders'
            ? []
            : Array.from({ length: 500 }, (_, tid) => ({ ...row, tid })),
      );
    },
  };
  const result = await new RecoverySession(h.journal, scope, source).recover(
    h.get().clientIntentId,
  );
  expect(h.calls[3]).toMatchObject({ startTime: now });
  expect(result.reason).toBe('FILL_PAGE_NO_PROGRESS');
});
it('fixed recovery transport rejects other accounts, writes, URL overrides and mainnet before IO', async () => {
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  const t = new TestnetRecoveryTransport(scope);
  for (const r of [
    { type: 'order', orders: [] },
    { type: 'orderStatus', user: '0x' + '2'.repeat(40), oid: 1 },
    { type: 'orderStatus', user: scope.account, oid: 1, url: 'https://x.test' },
  ])
    await expect(t.request(r)).rejects.toThrow();
  expect(() => new TestnetRecoveryTransport({ ...scope, network: 'mainnet' } as never)).toThrow();
  expect(network).not.toHaveBeenCalled();
});
it('recovery transport posts only to testnet info; HTTP 429 is not retried', async () => {
  const response = new Response('{}', { status: 429 });
  Object.defineProperty(response, 'url', { value: TESTNET_ENVIRONMENT.infoUrl });
  const network = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', network);
  await expect(
    new TestnetRecoveryTransport(scope).request({
      type: 'orderStatus',
      user: scope.account,
      oid: 1,
    }),
  ).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 429 });
  expect(network).toHaveBeenCalledTimes(1);
  expect(network).toHaveBeenCalledWith(
    TESTNET_ENVIRONMENT.infoUrl,
    expect.objectContaining({ redirect: 'error', credentials: 'omit' }),
  );
});

it('a failed recovery commit is not retried as an unknown outcome', async () => {
  const h = harness();
  const commit = vi
    .spyOn(h.journal, 'commitRecovery')
    .mockRejectedValue(new Error('STORAGE_TRANSACTION_FAILED'));
  await expect(
    new RecoverySession(h.journal, scope, h.source).recover(h.get().clientIntentId),
  ).rejects.toThrow('STORAGE_TRANSACTION_FAILED');
  expect(commit).toHaveBeenCalledTimes(1);
});

it('local rate deferral does not replace known order facts with unknown or release exposure', async () => {
  const h = harness();
  const before = h.get();
  const commit = vi.spyOn(h.journal, 'commitRecovery');
  const source: RecoverySource = {
    request: vi.fn().mockRejectedValue(new Error('RATE_LIMIT_WAIT')),
  };
  await expect(
    new RecoverySession(h.journal, scope, source).recover(before.clientIntentId),
  ).rejects.toThrow('RATE_LIMIT_WAIT');
  expect(commit).not.toHaveBeenCalled();
  expect(h.get().phase).toBe(before.phase);
  expect(h.get().filledSize).toBe(before.filledSize);
  expect(h.get().nonce).toBe(before.nonce);
});
