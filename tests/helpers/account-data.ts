import fixture from '../fixtures/synthetic/accounts.json' with { type: 'json' };
import type { AccountRequest } from '../../packages/hyperliquid-adapter/src/account/schema';
export { fixture };
export function accountRaw(request: AccountRequest, mode = 'disabled'): unknown {
  switch (request.type) {
    case 'userAbstraction':
      return mode;
    case 'spotClearinghouseState':
      return fixture.spot;
    case 'clearinghouseState':
      return { ...(request.dex === 'xyz' ? fixture.xyz : fixture.native), time: Date.now() };
    case 'openOrders':
    case 'frontendOpenOrders':
      return request.dex === 'xyz' ? fixture.xyzOrders : fixture.nativeOrders;
    case 'activeAssetData':
      return { ...fixture.limits, user: request.user, coin: request.coin };
  }
}
