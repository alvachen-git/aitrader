import { MAINNET_RELEASE as synthetic } from './mainnet-release';
// Fixed QA window and public fixture identity. Never used by the normal build.
export const MAINNET_RELEASE = Object.freeze({
  ...synthetic,
  openingMarkets: Object.freeze(['BTC']),
  trial: Object.freeze({
    id: 'synthetic-btc',
    startsAt: Date.UTC(2025, 0, 1),
    endsAt: Date.UTC(2040, 0, 1),
  }),
});
