/** Reviewed build configuration, never populated from a URL, localStorage or wallet state.
 * Before an explicitly authorized real-money acceptance run, set controlled mode,
 * the exact account(s) and markets in its reviewed test sheet, then rebuild.
 * Keep preview as the shipped default until real-account acceptance is recorded.
 */
import type { TrialWindow } from './types';
export const MAINNET_RELEASE: Readonly<{
  mode: 'preview' | 'controlled';
  synthetic: false;
  trial: TrialWindow | null;
  accounts: readonly string[];
  openingMarkets: readonly string[];
}> = Object.freeze({
  mode: 'preview',
  synthetic: false,
  trial: null,
  accounts: Object.freeze([]),
  openingMarkets: Object.freeze([]),
});
