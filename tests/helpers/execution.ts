import type { IntentSeed } from '../../packages/execution-domain/src';
export const scope = {
  network: 'testnet' as const,
  account: '0x' + '1'.repeat(40),
  signer: '0x' + '1'.repeat(40),
};
export const seed: IntentSeed = {
  scope,
  walletId: 'synthetic-only',
  reference: {
    key: { network: 'testnet', dex: '', coin: 'BTC' },
    assetId: 3,
    revision: 'a'.repeat(64),
  },
  draft: { side: 'buy', price: '60000', quantity: '1', reduceOnly: false, tif: 'Gtc' },
};
