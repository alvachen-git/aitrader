import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { addExact, compareExact, multiplyExact } from './decimal';

/** Read/preview capability never implies permission to sign or send an action. */
export function writeAccessIssue(account?: string): string | null {
  if (EXECUTION_PROFILE.network === 'testnet') return null;
  if (EXECUTION_PROFILE.mode !== 'controlled') return 'MAINNET_PREVIEW_ONLY';
  if (!account || !EXECUTION_PROFILE.accounts.includes(account.toLowerCase()))
    return 'MAINNET_ACCOUNT_NOT_APPROVED';
  return null;
}
export function assertWriteAccess(account?: string) {
  const issue = writeAccessIssue(account);
  if (issue) throw new Error(issue);
}
export function assertOpeningAccess(coin: string, reduceOnly: boolean) {
  if (EXECUTION_PROFILE.trial && (coin !== 'BTC' || reduceOnly)) throw new Error('TRIAL_OPEN_ONLY');
  if (!reduceOnly && !EXECUTION_PROFILE.openingMarkets.includes(coin))
    throw new Error('MARKET_NOT_APPROVED');
}
export function assertBatchOpeningLimits(rows: readonly { price: string; quantity: string }[]) {
  if (EXECUTION_PROFILE.trial) throw new Error('TRIAL_SINGLE_ONLY');
  if (rows.length < 2 || rows.length > EXECUTION_PROFILE.maxBatchOrders)
    throw new Error('BATCH_SIZE');
  const amount = rows.reduce(
    (total, row) => addExact(total, multiplyExact(row.price, row.quantity)),
    '0',
  );
  if (
    EXECUTION_PROFILE.maxBatchNotional &&
    compareExact(amount, EXECUTION_PROFILE.maxBatchNotional) > 0
  )
    throw new Error('BATCH_NOTIONAL_LIMIT');
}

export function assertTrialWindow(now = Date.now()) {
  const trial = EXECUTION_PROFILE.trial;
  if (trial && (now < trial.startsAt || now >= trial.endsAt)) throw new Error('TRIAL_WINDOW');
}
export function assertTrialNotional(notional: string) {
  if (compareExact(notional, '10') < 0 || compareExact(notional, '15') > 0)
    throw new Error('TRIAL_NOTIONAL');
}
