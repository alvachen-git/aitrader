import { expect, it } from 'vitest';
import { inspectPackageBoundary, inspectSourceBoundary } from '../../scripts/lib/source-boundaries';

it.each([
  ['apps/mainnet-web/app/x.ts', "const url = 'https://api.hyperliquid-testnet.xyz/info'"],
  ['packages/execution-client/src/x.ts', "import '../../execution-profile/src/testnet'"],
  ['packages/trading-ui/src/x.ts', "import '@stockperp/execution-profile/release'"],
  ['apps/web/app/x.ts', "import { X } from '@stockperp/execution-client'"],
  ['packages/execution-client/src/x.ts', "export * from '../../hyperliquid-adapter/src'"],
  ['apps/testnet-web/app/x.ts', "import('@nktkas/hyperliquid/api/exchange')"],
  ['apps/web/app/x.ts', "export * from '@nktkas/hyperliquid/signing'"],
  ['apps/web/app/x.ts', "require('viem/accounts')"],
  ['apps/testnet-web/app/x.ts', "const x = globalThis['fetch'];"],
  ['packages/execution-domain/src/x.ts', "import '@stockperp/execution-client'"],
  ['apps/testnet-web/app/x.ts', 'new WebSocket(url)'],
  ['apps/testnet-web/app/x.ts', "const url = 'https://api.hyperliquid.xyz/info'"],
  ['apps/testnet-web/app/x.ts', 'import(variable)'],
  ['apps/testnet-web/app/x.ts', 'wallet.signTypedData(data)'],
  ['packages/execution-client/src/x.ts', "import https from 'node:https'"],
])('blocks source capability violation in %s: %s', (path, source) => {
  expect(inspectSourceBoundary(path!, source!)).not.toEqual([]);
});
it('allows each fixed read transport and rejects cross-family manifest dependencies', () => {
  expect(
    inspectSourceBoundary(
      'packages/execution-client/src/execution-stream.ts',
      'new WebSocket(url)',
    ),
  ).toEqual([]);
  expect(
    inspectSourceBoundary('packages/execution-client/src/other.ts', 'new WebSocket(url)'),
  ).not.toEqual([]);
  expect(
    inspectSourceBoundary('packages/execution-client/src/execution-stream.ts', 'fetch(url)'),
  ).not.toEqual([]);
  expect(inspectSourceBoundary('packages/execution-client/src/http.ts', 'fetch(url)')).toEqual([]);
  expect(inspectSourceBoundary('packages/hyperliquid-adapter/src/http.ts', 'fetch(url)')).toEqual(
    [],
  );
  expect(
    inspectPackageBoundary('apps/web', {
      dependencies: { '@stockperp/execution-domain': 'workspace:*' },
    }),
  ).not.toEqual([]);
  expect(
    inspectPackageBoundary('apps/testnet-web', {
      dependencies: { '@stockperp/execution-client': 'workspace:*' },
    }),
  ).toEqual([]);
});

it('only the named action hash and address recovery imports are allowed in their two adapters', () => {
  const l1 = 'packages/execution-client/src/wallet/l1.ts';
  const signer = 'packages/execution-client/src/wallet/signer.ts';
  expect(
    inspectSourceBoundary(l1, "import { createL1ActionHash } from '@nktkas/hyperliquid/signing';"),
  ).toEqual([]);
  expect(inspectSourceBoundary(signer, "import { recoverTypedDataAddress } from 'viem';")).toEqual(
    [],
  );
  for (const text of [
    "import { signL1Action } from '@nktkas/hyperliquid/signing';",
    "import * as signing from '@nktkas/hyperliquid/signing';",
    "export * from '@nktkas/hyperliquid/signing';",
    "import('@nktkas/hyperliquid/signing');",
    "import { ExchangeClient } from '@nktkas/hyperliquid';",
    "fetch('/exchange')",
  ])
    expect(inspectSourceBoundary(l1, text)).not.toEqual([]);
  for (const text of [
    "import { createWalletClient } from 'viem';",
    "import('viem');",
    "import 'viem/accounts';",
  ])
    expect(inspectSourceBoundary(signer, text)).not.toEqual([]);
  expect(
    inspectSourceBoundary(
      'apps/web/app/x.ts',
      "import { createL1ActionHash } from '@nktkas/hyperliquid/signing';",
    ),
  ).not.toEqual([]);
  expect(
    inspectPackageBoundary('packages/execution-client', {
      dependencies: { '@nktkas/hyperliquid': '0.33.3', viem: '2.58.8' },
    }),
  ).toEqual([]);
});
