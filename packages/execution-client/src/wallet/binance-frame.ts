import { createTestnetWalletProvider } from './policy';
import { BINANCE_CHANNEL } from './binance-qr';
import type { InjectedProvider } from './controller';

/** SDK 1.1.13 stores sessions in localStorage without a configurable storage adapter.
 * Override only this owned iframe's Storage property, before importing the SDK.
 * The parent page and other tabs retain their original Storage objects.
 */
export function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(String(key)) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(String(key));
    },
    setItem: (key, value) => {
      values.set(String(key), String(value));
    },
  };
}

export function startBinanceFrame() {
  if (window.parent === window) return () => {};
  const origin = location.origin;
  // The pinned SDK logs raw RPC requests and relay traffic. Silence only this disposable
  // frame's console before loading it; the parent page keeps its normal diagnostics.
  // No signature, address, session key or typed payload may reach persistent logs.
  for (const method of ['debug', 'log', 'info', 'trace', 'warn', 'error'] as const)
    Object.defineProperty(window.console, method, { configurable: true, value: () => {} });
  const storage = createMemoryStorage();
  // Fail closed if storage isolation is unsupported; never fall back to persistent sessions.
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  let active = true;
  let provider: (InjectedProvider & { disconnect(): void }) | null = null;
  let loading: Promise<InjectedProvider> | null = null;
  const post = (data: Record<string, unknown>) => {
    if (active) window.parent.postMessage({ channel: BINANCE_CHANNEL, ...data }, origin);
  };
  const load = () =>
    (loading ??= (async () => {
      const { default: BinanceProvider } = await import('@binance/w3w-ethereum-provider');
      if (!active) throw new Error('CANCELLED');
      // The factory getProvider() chooses an installed extension. The constructor forces QR.
      const sdk = new BinanceProvider({
        chainId: 1,
        lng: new URL(location.href).searchParams.get('lang') === 'en' ? 'en' : 'zh-TW',
      });
      provider = sdk;
      for (const name of ['accountsChanged', 'chainChanged', 'disconnect'])
        sdk.on(name, (value: unknown) => post({ type: 'event', event: name, value }));
      return sdk;
    })());
  const stop = () => {
    if (!active) return;
    active = false;
    window.removeEventListener('message', message);
    window.removeEventListener('pagehide', stop);
    try {
      provider?.disconnect();
    } finally {
      storage.clear();
    }
  };
  const handle = async (data: Record<string, unknown>) => {
    const id = data.id;
    if (!Number.isSafeInteger(id)) return;
    try {
      // Validate before importing a network-capable SDK, including malformed methods.
      const guard = createTestnetWalletProvider({
        request: async (request) => {
          if (!provider && request.method !== 'eth_requestAccounts')
            throw new Error('NOT_CONNECTED');
          return createTestnetWalletProvider(await load()).request(request);
        },
      });
      const result = await guard.request({
        method: data.method as string,
        ...(data.params === undefined ? {} : { params: data.params as unknown[] }),
      });
      post({ type: 'response', id, result, connected: data.method === 'eth_requestAccounts' });
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      post({ type: 'response', id, error: true, code: typeof code === 'number' ? code : null });
    }
  };
  const message = (event: MessageEvent) => {
    if (
      event.source !== window.parent ||
      event.origin !== origin ||
      !event.data ||
      event.data.channel !== BINANCE_CHANNEL
    )
      return;
    if (event.data.type === 'dispose') {
      try {
        stop();
      } finally {
        window.parent.postMessage({ channel: BINANCE_CHANNEL, type: 'disposed' }, origin);
      }
    } else if (active && event.data.type === 'request') void handle(event.data);
  };
  window.addEventListener('message', message);
  window.addEventListener('pagehide', stop);
  post({ type: 'ready' });
  return stop;
}
