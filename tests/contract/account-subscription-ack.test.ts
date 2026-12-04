import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  accountSubscriptionSchema,
  decodeAccountMessage,
  matchesAccountSubscriptionAck,
} from '../../packages/hyperliquid-adapter/src/account/protocol';
import { serializeReadOnlyWsMessage } from '../../packages/hyperliquid-adapter/src/policy';
const user = '0x' + '0'.repeat(40);

it('decodes all six actual mainnet zero-address acknowledgements, including spotState', () => {
  const capture = JSON.parse(
    readFileSync('docs/qa/s1-07/account-frame-fix/zero-address-before.json', 'utf8'),
  );
  expect(capture.acks).toHaveLength(6);
  for (const ack of capture.acks) {
    const decoded = decodeAccountMessage(JSON.stringify(ack));
    expect(decoded).toMatchObject({
      channel: 'ack',
      method: 'subscribe',
    });
    if (decoded.channel !== 'ack') throw new Error('Expected acknowledgement');
    expect(
      capture.subscriptions.filter((s: unknown) =>
        matchesAccountSubscriptionAck(accountSubscriptionSchema.parse(s), decoded.subscription),
      ),
    ).toHaveLength(1);
  }
});

it.each([
  [false, {}, true],
  [false, { isPortfolioMargin: false }, true],
  [false, { ignorePortfolioMargin: false }, true],
  [false, { isPortfolioMargin: false, ignorePortfolioMargin: false }, true],
  [false, { isPortfolioMargin: true }, false],
  [false, { ignorePortfolioMargin: true }, false],
  [false, { isPortfolioMargin: true, ignorePortfolioMargin: false }, false],
  [true, { ignorePortfolioMargin: false }, false],
  [true, { ignorePortfolioMargin: true }, false],
  [true, { isPortfolioMargin: true, ignorePortfolioMargin: false }, false],
  [true, { isPortfolioMargin: true }, true],
  [true, {}, false],
] as const)('matches only compatible spot receipts (%s, %j)', (requestedFlag, flags, matches) => {
  const decoded = decodeAccountMessage(
    JSON.stringify({
      channel: 'subscriptionResponse',
      data: { method: 'subscribe', subscription: { type: 'spotState', user, ...flags } },
    }),
  );
  if (decoded.channel !== 'ack') throw new Error('Expected acknowledgement');
  expect(
    matchesAccountSubscriptionAck(
      { type: 'spotState', user, isPortfolioMargin: requestedFlag },
      decoded.subscription,
    ),
  ).toBe(matches);
  expect(
    matchesAccountSubscriptionAck(
      { type: 'spotState', user: '0x' + '1'.repeat(40), isPortfolioMargin: requestedFlag },
      decoded.subscription,
    ),
  ).toBe(false);
});

it('does not admit unknown or malformed receipt flags or widen outgoing requests', () => {
  for (const extra of [{ ignorePortfolioMargin: 'false' }, { unrelatedFlag: false }])
    expect(() =>
      decodeAccountMessage(
        JSON.stringify({
          channel: 'subscriptionResponse',
          data: { method: 'subscribe', subscription: { type: 'spotState', user, ...extra } },
        }),
      ),
    ).toThrow();
  const subscription = { type: 'spotState', user, ignorePortfolioMargin: false };
  expect(() => accountSubscriptionSchema.parse(subscription)).toThrow();
  expect(() => serializeReadOnlyWsMessage({ method: 'subscribe', subscription })).toThrow();
});

it('keeps DEX, channel and coin identities distinct regardless of object key order', () => {
  expect(
    matchesAccountSubscriptionAck(
      { user, dex: 'xyz', type: 'openOrders' },
      { type: 'openOrders', user, dex: 'xyz' },
    ),
  ).toBe(true);
  expect(
    matchesAccountSubscriptionAck(
      { type: 'openOrders', user, dex: 'xyz' },
      { type: 'openOrders', user, dex: '' },
    ),
  ).toBe(false);
  expect(
    matchesAccountSubscriptionAck(
      { type: 'openOrders', user, dex: 'xyz' },
      { type: 'clearinghouseState', user, dex: 'xyz' },
    ),
  ).toBe(false);
  expect(
    matchesAccountSubscriptionAck(
      { type: 'activeAssetData', user, coin: 'xyz:NVDA' },
      { type: 'activeAssetData', user, coin: 'xyz:TSLA' },
    ),
  ).toBe(false);
});
