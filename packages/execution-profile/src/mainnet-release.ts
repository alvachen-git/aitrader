/** Reviewed build configuration, never populated from a URL, localStorage or wallet state.
 * Before an explicitly authorized real-money acceptance run, set controlled mode,
 * the exact account(s) and markets in its reviewed test sheet, then rebuild.
 * Keep preview as the shipped default until real-account acceptance is recorded.
 */
export const MAINNET_RELEASE: Readonly<{
  mode: 'preview' | 'controlled';
  accounts: readonly string[];
  openingMarkets: readonly string[];
}> = Object.freeze({
  mode: 'preview',
  accounts: Object.freeze([]),
  openingMarkets: Object.freeze([]),
});
