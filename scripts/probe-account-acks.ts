import { mkdir, writeFile } from 'node:fs/promises';
import { createAccountSocketFactory } from '../packages/hyperliquid-adapter/src/quotes/socket';
import {
  decodeAccountMessage,
  matchesAccountSubscriptionAck,
  type AccountSubscription,
} from '../packages/hyperliquid-adapter/src/account/protocol';

// Explicit, bounded mainnet shape check. Never accepts a user's account or wallet.
if (process.env.CI) throw new Error('LIVE_PROBE_DISABLED_IN_CI');
if (process.argv.length > 2) throw new Error('THIS_PROBE_ACCEPTS_NO_ARGUMENTS');
const user = '0x' + '0'.repeat(40);
const subscriptions: AccountSubscription[] = [
  { type: 'clearinghouseState', user, dex: '' },
  { type: 'clearinghouseState', user, dex: 'xyz' },
  { type: 'openOrders', user, dex: '' },
  { type: 'openOrders', user, dex: 'xyz' },
  { type: 'activeAssetData', user, coin: 'xyz:NVDA' },
  { type: 'spotState', user, isPortfolioMargin: false },
];
const startedAtUtc = new Date().toISOString();
const acks: { receivedAtUtc: string; message: unknown }[] = [];
const channels: Record<string, number> = {};
const errors: { channel: string; code: string }[] = [];
const confirmed = new Set<string>();
let socketOpened = false;
const socket = createAccountSocketFactory()({
  open() {
    socketOpened = true;
    for (const subscription of subscriptions) socket.send({ method: 'subscribe', subscription });
  },
  message(raw) {
    let channel = 'unparsed';
    try {
      const message = JSON.parse(raw);
      channel = typeof message.channel === 'string' ? message.channel : 'unknown';
      channels[channel] = (channels[channel] ?? 0) + 1;
      // Only public-zero-address receipts are saved, never account data payloads.
      if (channel === 'subscriptionResponse')
        acks.push({ receivedAtUtc: new Date().toISOString(), message });
      const decoded = decodeAccountMessage(raw);
      if (decoded.channel === 'error') errors.push({ channel, code: 'SERVER_ERROR' });
      if (decoded.channel !== 'ack' || decoded.method !== 'subscribe') return;
      const requested = subscriptions.find((s) =>
        matchesAccountSubscriptionAck(s, decoded.subscription),
      );
      if (requested) confirmed.add(JSON.stringify(requested));
      else errors.push({ channel, code: 'UNMATCHED_ACK' });
    } catch (error) {
      errors.push({ channel, code: error instanceof Error ? error.name : 'DECODE_ERROR' });
    }
  },
  close() {
    errors.push({ channel: 'transport', code: 'EARLY_CLOSE' });
  },
  error() {
    errors.push({ channel: 'transport', code: 'SOCKET_ERROR' });
  },
});
await new Promise((resolve) => setTimeout(resolve, 10_000));
socket.close();
const status =
  socketOpened && confirmed.size === subscriptions.length && errors.length === 0
    ? 'ACKS_VERIFIED'
    : 'INCOMPLETE';
const directory = 'docs/qa/s1-07/account-frame-fix/probes';
const file = `${directory}/${startedAtUtc.replaceAll(':', '-')}.json`;
await mkdir(directory, { recursive: true });
await writeFile(
  file,
  JSON.stringify(
    {
      kind: 'zero-address-six-subscription-ack-probe',
      startedAtUtc,
      completedAtUtc: new Date().toISOString(),
      status,
      subscriptions,
      acknowledgedSubscriptions: confirmed.size,
      acks,
      channels,
      errors,
      limitation: 'Receipt compatibility only; no real-wallet or account-mode acceptance.',
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
console.log(JSON.stringify({ file, status, acknowledgedSubscriptions: confirmed.size, errors }));
if (status !== 'ACKS_VERIFIED') process.exitCode = 1;
