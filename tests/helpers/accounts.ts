import { vi } from 'vitest';
import { fixture, accountRaw } from './account-data';
import { observedAccountAck } from './account-ack';
import {
  decodeAccountResponse,
  type AccountRequest,
} from '../../packages/hyperliquid-adapter/src/account/schema';
import type {
  AccountReader,
  AccountSnapshot,
} from '../../packages/hyperliquid-adapter/src/account/reader';
import type { AccountSubscription } from '../../packages/hyperliquid-adapter/src/account/protocol';
import type {
  SocketHandlers,
  QuoteSocketFactory,
} from '../../packages/hyperliquid-adapter/src/quotes/socket';
export { fixture, accountRaw } from './account-data';
export function accountSnapshot(
  request: AccountRequest,
  raw = accountRaw(request),
): AccountSnapshot {
  return {
    network: 'mainnet',
    request,
    receivedAtMs: Date.now(),
    sourceEventAtMs: null,
    response: decodeAccountResponse(request, raw),
    evidence: {
      request,
      data: raw,
      rawText: JSON.stringify(raw),
      endpoint: 'https://api.hyperliquid.xyz/info',
      status: 200,
      startedAtMs: Date.now(),
      receivedAtMs: Date.now(),
    },
  };
}
export function accountReader(mode = 'disabled') {
  return {
    request: vi.fn<AccountReader['request']>().mockImplementation(async (request, signal) => {
      signal?.throwIfAborted();
      return accountSnapshot(request, accountRaw(request, mode));
    }),
  };
}
export class AccountWire {
  sent: { method: string; subscription?: AccountSubscription }[] = [];
  closed = false;
  constructor(readonly handlers: SocketHandlers) {}
  send(input: unknown) {
    this.sent.push(input as (typeof this.sent)[number]);
  }
  close() {
    this.closed = true;
  }
  emit(channel: string, data?: unknown) {
    this.handlers.message(JSON.stringify({ channel, data }));
  }
  open() {
    this.handlers.open();
  }
  seed() {
    for (const item of [...this.sent]) {
      if (item.method !== 'subscribe' || !item.subscription) continue;
      this.emit('subscriptionResponse', {
        ...item,
        subscription: observedAccountAck(item.subscription),
      });
      const s = item.subscription;
      if (s.type === 'clearinghouseState')
        this.emit(s.type, {
          user: s.user,
          dex: s.dex,
          clearinghouseState: accountRaw({ type: s.type, user: s.user, dex: s.dex }),
        });
      if (s.type === 'openOrders')
        this.emit(s.type, {
          user: s.user,
          dex: s.dex,
          orders: s.dex === 'xyz' ? fixture.xyzOrders : [],
        });
      if (s.type === 'spotState') this.emit(s.type, { user: s.user, spotState: fixture.spot });
      if (s.type === 'activeAssetData')
        this.emit(s.type, accountRaw({ type: s.type, user: s.user, coin: s.coin }));
    }
  }
}
export function accountSockets() {
  const wires: AccountWire[] = [];
  const factory: QuoteSocketFactory = (handlers) => {
    const wire = new AccountWire(handlers);
    wires.push(wire);
    return wire;
  };
  return { factory, wires, latest: () => wires.at(-1)! };
}
