import { expect, it, vi } from 'vitest';
import { emptyMarket } from '../../packages/execution-client/src/market-stream';
import {
  diagnosticReport,
  recordMarketHealth,
} from '../../packages/trading-ui/src/terminal/diagnostics';

it('keeps a bounded diagnostic history of public feed health without quote or account contents', () => {
  vi.useFakeTimers();
  try {
    const state = emptyMarket('BTC', '1h');
    const extra = {
      ...state,
      account: '0x' + 'a'.repeat(40),
      quote: { coin: 'BTC' as const, markPx: '59123.45', receivedAt: Date.now() },
    };
    for (let i = 0; i < 140; i++) {
      vi.setSystemTime(100000 + i * 11000);
      recordMarketHealth(extra);
    }
    recordMarketHealth(extra);
    const report = diagnosticReport([]);
    expect(report.marketHealth).toHaveLength(120);
    expect(report.marketHealth.at(-1)).toMatchObject({
      coin: 'BTC',
      reason: 'subscriptions',
      acknowledgements: 0,
    });
    expect(JSON.stringify(report)).not.toMatch(
      /0x[a-f0-9]{40}|59123\.45|signature|privateKey|levels/,
    );
    report.marketHealth.length = 0;
    expect(diagnosticReport([]).marketHealth).toHaveLength(120);
  } finally {
    vi.useRealTimers();
  }
});
