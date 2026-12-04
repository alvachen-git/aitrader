// Synthetic QA only: public scalar-1 account. No user wallet is ever enabled by this fixture.
export const MAINNET_RELEASE = Object.freeze({
  mode: 'controlled' as const,
  synthetic: true,
  trial: null,
  accounts: Object.freeze(['0x7e5f4552091a69125d5dfcb7b8c2659029395bdf']),
  openingMarkets: Object.freeze(['BTC', 'xyz:NVDA']),
});
