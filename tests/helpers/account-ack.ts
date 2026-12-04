import type { AccountSubscription } from '../../packages/hyperliquid-adapter/src/account/protocol';

/** Observed default mainnet receipt; portfolio-margin behavior is not inferred. */
export function observedAccountAck(subscription: AccountSubscription) {
  return subscription.type === 'spotState' && subscription.isPortfolioMargin !== true
    ? { type: 'spotState' as const, user: subscription.user, ignorePortfolioMargin: false }
    : subscription;
}
