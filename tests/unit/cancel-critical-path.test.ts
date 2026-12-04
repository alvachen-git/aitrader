import { browserRateBudget } from '../../packages/execution-client/src/rate-budget';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { ExecutionTrading } from '../../packages/execution-client/src/trading';
import { TestnetRegistry } from '../../packages/execution-client/src/registry';
import { TestnetRecoveryTransport } from '../../packages/execution-client/src/http';
import type { SigningBinding } from '../../packages/execution-client/src/wallet/types';
import {
  newJournal,
  prepareIntent,
  markDispatchStarted,
  type CancelRecord,
  type ExecutionScope,
} from '../../packages/execution-domain/src';
import { testnetMetadata } from '../helpers/testnet';
import { signSynthetic, syntheticAddress } from '../helpers/signing';
import { scope, seed } from '../helpers/execution';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
for (const historyCount of [0, 20, 100])
  it(`cancel critical reads are constant with ${historyCount} historical intents; receipt is not final status`, async () => {
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_key: string, _options: unknown, fn: (lock: object) => unknown) => fn({}),
      },
    });
    const binding: SigningBinding = {
      account: syntheticAddress,
      chainId: '0x38',
      walletId: 'synthetic',
      isCurrent: () => true,
      onInvalidate: () => () => undefined,
      provider: {
        request: async (request) =>
          request.method === 'eth_accounts'
            ? [syntheticAddress]
            : request.method === 'eth_chainId'
              ? '0x38'
              : signSynthetic(request.params![1] as string),
      },
    };
    const service = new ExecutionTrading(binding);
    try {
      vi.spyOn(service.journal, 'work').mockResolvedValue([]);
      vi.spyOn(service.journal, 'dispatchDeadline').mockImplementation(
        async () => Date.now() + 30_000,
      );
      vi.spyOn(service.queue, 'enqueue').mockImplementation((_work, _available, _at, run) =>
        run(new AbortController().signal),
      );
      const registry = await TestnetRegistry.create(await testnetMetadata());
      let agents: { address: string; name: string; validUntil: number }[] = [],
        record: CancelRecord;
      vi.spyOn(service.journal, 'reserveNonce').mockImplementation(async () => Date.now());
      const request = vi.spyOn(service.account, 'request').mockImplementation(async (input) => {
        const body = input as { type: string };
        if (body.type !== 'extraAgents')
          throw new Error('Unnecessary cancel preflight: ' + body.type);
        return {
          network: 'testnet',
          endpoint: 'https://api.hyperliquid-testnet.xyz/info',
          request: input as never,
          startedAtMs: Date.now(),
          receivedAtMs: Date.now(),
          data: agents,
        };
      });
      const target = vi
        .spyOn(TestnetRecoveryTransport.prototype, 'request')
        .mockImplementation(async (input) => {
          const at = Date.now();
          return {
            network: 'testnet',
            endpoint: 'https://api.hyperliquid-testnet.xyz/info',
            request: input as never,
            startedAtMs: at,
            receivedAtMs: at,
            data: {
              status: 'order',
              order: {
                status: 'open',
                statusTimestamp: at,
                order: {
                  coin: 'BTC',
                  oid: 7,
                  side: 'B',
                  limitPx: '59000',
                  sz: '0.0002',
                  origSz: '0.0002',
                  timestamp: at,
                },
              },
            },
          };
        });
      const send = vi.spyOn(service.exchange, 'send').mockImplementation(async (input) => {
        const action = (
          input as { action: { type: string; agentAddress: string; agentName: string } }
        ).action;
        if (action.type === 'approveAgent') {
          agents = [
            {
              address: action.agentAddress,
              name: action.agentName,
              validUntil: Number(action.agentName.split(' ').at(-1)),
            },
          ];
          return { status: 'ok', response: { type: 'default' } };
        }
        return { status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } };
      });
      await service.enableSession();
      request.mockClear();
      send.mockClear();
      const metadata = vi.spyOn(service.reader, 'loadRegistry').mockResolvedValue(registry);
      const old = markDispatchStarted(
        prepareIntent(newJournal(scope), seed, Date.now(), new Uint8Array(32)).intent,
        Date.now(),
      );
      vi.spyOn(service.journal, 'all').mockResolvedValue([
        {
          ...newJournal(scope),
          intents: Array.from({ length: historyCount }, () => ({ ...old, phase: 'open' as const })),
        },
      ]);
      vi.spyOn(service.journal, 'prepareCancel').mockImplementation(
        async (_scope: ExecutionScope, reference, oid) => {
          record = {
            id: 'intent_' + 'a'.repeat(32),
            reference,
            oid,
            nonce: Date.now(),
            createdAtMs: Date.now(),
            phase: 'prepared',
            reason: 'PREPARED',
          };
          return record;
        },
      );
      vi.spyOn(service.journal, 'updateCancel').mockImplementation(
        async (_scope, _id, phase, reason) => (record = { ...record, phase, reason }),
      );
      const result = await service.cancel('BTC', 7, () => {
        throw new Error('observer failed');
      });
      expect(request.mock.calls.map(([r]) => (r as { type: string }).type)).toEqual([
        'extraAgents',
      ]);
      expect(target).toHaveBeenCalledExactlyOnceWith(
        { type: 'orderStatus', user: syntheticAddress, oid: 7 },
        expect.any(AbortSignal),
        'cancel',
      );
      expect(metadata).toHaveBeenCalledTimes(1); // the fixed four metadata requests
      expect(send).toHaveBeenCalledTimes(1);
      expect(result.acknowledgement).toBe('accepted');
      expect(result.record.phase).toBe('unknown');
      expect(send.mock.calls[0]![0]).toMatchObject({
        action: { type: 'cancel', cancels: [{ o: 7 }] },
      });
    } finally {
      service.close();
    }
  });

beforeEach(() => {
  vi.spyOn(browserRateBudget, 'quotaAge').mockResolvedValue(0);
  vi.spyOn(browserRateBudget, 'action').mockResolvedValue();
});
