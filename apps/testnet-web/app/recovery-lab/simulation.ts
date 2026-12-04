import { TESTNET_ENVIRONMENT, type PendingIntent } from '@stockperp/execution-domain';
import type { RecoverySource } from '@stockperp/execution-client';

/** Explicitly synthetic: no network or wallet methods exist in this source. */
export function simulationSource(intent: PendingIntent, scenario: string): RecoverySource {
  return {
    async request(input: unknown) {
      const request = input as { type: string },
        now = Date.now();
      if (scenario === 'failure') throw new Error('SIMULATED_TIMEOUT');
      const partial = ['partial', 'canceled', 'conflict'].includes(scenario);
      const order = {
        coin: intent.seed.reference.key.coin,
        side: 'B',
        limitPx: '60000',
        origSz: '1',
        sz: partial ? '0.75' : scenario === 'filled' ? '0' : '1',
        oid: 42,
        timestamp: intent.createdAtMs,
        cloid: intent.cloid,
        reduceOnly: false,
      };
      const wire =
        scenario === 'filled'
          ? 'filled'
          : ['canceled', 'conflict'].includes(scenario)
            ? 'canceled'
            : 'open';
      const fill = {
        coin: order.coin,
        side: 'B',
        px: '60000',
        sz: scenario === 'filled' ? '1' : '0.25',
        time: intent.createdAtMs,
        oid: 42,
        tid: 1,
        fee: '0.01',
        feeToken: 'USDC',
        builderFee: '0.002',
        hash: 'synthetic-only',
        startPosition: '0',
        closedPnl: '0',
        dir: 'Open Long',
        crossed: false,
      };
      const data =
        request.type === 'orderStatus'
          ? scenario === 'absent'
            ? { status: 'unknownOid' }
            : { status: 'order', order: { order, status: wire, statusTimestamp: now } }
          : request.type === 'frontendOpenOrders'
            ? ['open', 'partial', 'conflict'].includes(scenario)
              ? [order]
              : []
            : partial || scenario === 'filled'
              ? [fill, fill]
              : [];
      return {
        network: 'testnet',
        endpoint: TESTNET_ENVIRONMENT.infoUrl,
        request: input,
        startedAtMs: now,
        receivedAtMs: now,
        data,
      };
    },
  };
}
