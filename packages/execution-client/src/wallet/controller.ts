import { createReadOnlyWalletProvider, type WalletReadProvider } from './policy';
import { addressSchema } from '@stockperp/execution-domain';
import type { SigningBinding } from './types';
const accountAddress = addressSchema.transform((value) => value.toLowerCase());

type Listener = (...args: unknown[]) => void;
export interface InjectedProvider extends WalletReadProvider {
  on(event: string, listener: Listener): unknown;
  removeListener(event: string, listener: Listener): unknown;
}
export type WalletChoice = {
  id: string;
  name: string;
  rdns: string;
  discovery: 'eip6963' | 'legacy' | 'remote';
  icon?: string;
};
export type WalletState = {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  providerId: string | null;
  address: string | null;
  chainId: string | null;
  error: string | null;
  revision: number;
};
function isProvider(value: unknown): value is InjectedProvider {
  return (
    !!value &&
    typeof value === 'object' &&
    ['request', 'on', 'removeListener'].every(
      (k) => typeof (value as Record<string, unknown>)[k] === 'function',
    )
  );
}
function addressFrom(value: unknown) {
  if (!Array.isArray(value) || !value.every((v) => accountAddress.safeParse(v).success))
    throw new Error('INVALID_WALLET_ACCOUNTS');
  return value.length ? accountAddress.parse(value[0]) : null;
}
function errorCode(error: unknown) {
  if (error instanceof Error && error.message === 'WALLET_TIMEOUT') return 'WALLET_TIMEOUT';
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
  return code === 100001
    ? 'CONNECTION_CANCELLED'
    : code === 4001 || code === 100002
      ? 'CONNECTION_REJECTED'
      : code === -32002
        ? 'WALLET_REQUEST_PENDING'
        : 'WALLET_UNAVAILABLE';
}

/** Browser discovery does not request accounts; only connect() may open a wallet permission prompt. */
export class WalletController {
  readonly #providers = new Map<
    string,
    {
      info: WalletChoice;
      provider: InjectedProvider;
      release?: () => void;
    }
  >();
  #release: (() => void) | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #pending = new Set<() => void>();
  #state: WalletState = {
    status: 'disconnected',
    providerId: null,
    address: null,
    chainId: null,
    error: null,
    revision: 0,
  };
  #target: EventTarget | null = null;
  #bound: { provider: InjectedProvider; entries: [string, Listener][] } | null = null;
  #generation = 0;
  #eventVersion = 0;
  #disposed = false;
  readonly #announce = (event: Event) => {
    try {
      const detail = (event as CustomEvent<unknown>).detail;
      if (
        !detail ||
        typeof detail !== 'object' ||
        !('info' in detail) ||
        !('provider' in detail) ||
        !isProvider(detail.provider)
      )
        return;
      const info = detail.info as Record<string, unknown>;
      if (
        typeof info.uuid !== 'string' ||
        !/^[0-9a-f-]{36}$/i.test(info.uuid) ||
        typeof info.name !== 'string' ||
        !info.name.trim() ||
        info.name.length > 80 ||
        typeof info.rdns !== 'string' ||
        info.rdns.length > 128
      )
        return;
      this.#register(
        {
          id: info.uuid,
          name: info.name,
          rdns: info.rdns,
          discovery: 'eip6963',
          // Render only bounded image data, never a provider-supplied remote URL or HTML.
          ...(typeof info.icon === 'string' &&
          info.icon.length <= 131072 &&
          /^data:image\/(?:png|jpeg|webp|svg\+xml)[;,]/i.test(info.icon)
            ? { icon: info.icon }
            : {}),
        },
        detail.provider,
      );
    } catch {
      /* Malformed announcements do not become selectable wallets. */
    }
  };
  #register(info: WalletChoice, provider: InjectedProvider) {
    if (this.#providers.size >= 20 || this.#providers.has(info.id)) return;
    const prior = [...this.#providers.values()].find((v) => v.provider === provider);
    if (prior) return;
    this.#providers.set(info.id, { info, provider });
    this.#notify();
  }
  addRemoteWallet(
    info: Omit<WalletChoice, 'discovery'>,
    provider: InjectedProvider,
    release: () => void,
  ) {
    if (this.#disposed || this.#providers.has(info.id)) return;
    this.#providers.set(info.id, { info: { ...info, discovery: 'remote' }, provider, release });
    this.#notify();
  }
  start(target: EventTarget, legacy?: unknown, binance?: unknown) {
    if (this.#target || this.#disposed) return;
    this.#target = target;
    target.addEventListener('eip6963:announceProvider', this.#announce);
    target.dispatchEvent(new Event('eip6963:requestProvider'));
    // Binance documents a dedicated namespace; do not rely on window.ethereum ownership.
    if (isProvider(binance))
      this.#register(
        {
          id: 'binance-injected',
          name: 'Binance Wallet（擴充功能 / App 內建）',
          rdns: 'com.binance.wallet',
          discovery: 'legacy',
        },
        binance,
      );
    const entries =
      legacy &&
      typeof legacy === 'object' &&
      'providers' in legacy &&
      Array.isArray(legacy.providers)
        ? legacy.providers
        : [legacy];
    for (const [index, candidate] of entries.entries())
      if (isProvider(candidate)) {
        const flags = candidate as unknown as {
          isRabby?: boolean;
          isMetaMask?: boolean;
          isBinance?: boolean;
        };
        this.#register(
          {
            id: 'legacy-' + index,
            name: flags.isBinance
              ? 'Binance Wallet (legacy)'
              : flags.isRabby
                ? 'Rabby (legacy)'
                : flags.isMetaMask
                  ? 'MetaMask (legacy)'
                  : 'Injected wallet ' + (index + 1),
            rdns: '',
            discovery: 'legacy',
          },
          candidate,
        );
      }
  }
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #notify() {
    for (const listener of this.#listeners) listener();
  }
  getSnapshot() {
    return { ...this.#state, choices: [...this.#providers.values()].map((v) => ({ ...v.info })) };
  }
  #set(patch: Partial<WalletState>) {
    this.#state = { ...this.#state, ...patch, revision: this.#state.revision + 1 };
    this.#notify();
  }
  #detach() {
    if (this.#bound)
      for (const [event, listener] of this.#bound.entries)
        this.#bound.provider.removeListener(event, listener);
    this.#bound = null;
    const release = this.#release;
    this.#release = undefined;
    release?.();
  }
  async #request(
    provider: InjectedProvider,
    method: 'eth_requestAccounts' | 'eth_accounts' | 'eth_chainId',
    timeoutMs = 15_000,
  ) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel = () => {};
    try {
      return await Promise.race([
        createReadOnlyWalletProvider(provider).request({ method }),
        new Promise<never>((_, reject) => {
          cancel = () => {
            clearTimeout(timer);
            reject(new Error('WALLET_REQUEST_CANCELLED'));
          };
          this.#pending.add(cancel);
          timer = setTimeout(() => reject(new Error('WALLET_TIMEOUT')), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      this.#pending.delete(cancel);
    }
  }
  async connect(id: string) {
    if (this.#disposed) return;
    if (this.#state.status === 'connecting' && this.#state.providerId === id) return;
    const entry = this.#providers.get(id);
    if (!entry) {
      this.disconnect();
      this.#set({ status: 'error', error: 'WALLET_NOT_FOUND' });
      return;
    }
    this.disconnect();
    const generation = this.#generation;
    const { provider } = entry;
    this.#release = entry.release;
    this.#set({ status: 'connecting', providerId: id, error: null });
    const changed: Listener = (accounts) => {
      if (generation !== this.#generation) return;
      this.#eventVersion++;
      try {
        const address = addressFrom(accounts);
        if (!address) this.disconnect();
        else this.#set({ address, status: 'connected', error: null });
      } catch {
        this.disconnect();
        this.#set({ status: 'error', error: 'INVALID_WALLET_ACCOUNTS' });
      }
    };
    const chain: Listener = (chainId) => {
      if (generation !== this.#generation) return;
      this.#set({
        chainId: typeof chainId === 'string' && /^0x[0-9a-f]+$/i.test(chainId) ? chainId : null,
      });
      void this.recheck();
    };
    const disconnected: Listener = () => {
      if (generation === this.#generation) this.disconnect();
    };
    this.#bound = {
      provider,
      entries: [
        ['accountsChanged', changed],
        ['chainChanged', chain],
        ['disconnect', disconnected],
      ],
    };
    for (const [event, listener] of this.#bound.entries) provider.on(event, listener);
    const version = this.#eventVersion;
    try {
      const accounts = await this.#request(
        provider,
        'eth_requestAccounts',
        entry.info.discovery === 'remote' ? 180_000 : 15_000,
      );
      if (generation !== this.#generation) return;
      if (version === this.#eventVersion) changed(accounts);
      if (generation !== this.#generation) return;
      const chainId = await this.#request(provider, 'eth_chainId');
      if (generation === this.#generation)
        this.#set({
          chainId: typeof chainId === 'string' && /^0x[0-9a-f]+$/i.test(chainId) ? chainId : null,
        });
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#detach();
      this.#generation++;
      this.#set({ status: 'error', address: null, chainId: null, error: errorCode(error) });
    }
  }
  signingBinding(): SigningBinding {
    const state = this.#state,
      provider = this.#bound?.provider;
    if (
      state.status !== 'connected' ||
      !provider ||
      !state.address ||
      !state.chainId ||
      !state.providerId
    )
      throw new Error('WALLET_NOT_CONNECTED');
    const revision = state.revision;
    const isCurrent = () =>
      !this.#disposed && this.#state.revision === revision && this.#bound?.provider === provider;
    return Object.freeze({
      provider,
      walletId: state.providerId,
      account: state.address,
      chainId: state.chainId,
      isCurrent,
      onInvalidate: (callback: () => void) =>
        this.subscribe(() => {
          if (!isCurrent()) callback();
        }),
    });
  }
  async recheck() {
    const bound = this.#bound;
    if (!bound || this.#state.status !== 'connected') return;
    const generation = this.#generation,
      version = this.#eventVersion;
    try {
      const accounts = await this.#request(bound.provider, 'eth_accounts');
      if (generation !== this.#generation || version !== this.#eventVersion) return;
      const address = addressFrom(accounts);
      if (!address) this.disconnect();
      else this.#set({ address, status: 'connected', error: null });
    } catch {
      if (generation === this.#generation) {
        this.disconnect();
        this.#set({ status: 'error', error: 'WALLET_UNAVAILABLE' });
      }
    }
  }
  disconnect() {
    this.#generation++;
    for (const cancel of this.#pending) cancel();
    this.#pending.clear();
    this.#detach();
    this.#set({
      status: 'disconnected',
      providerId: null,
      address: null,
      chainId: null,
      error: null,
    });
  }
  dispose() {
    this.disconnect();
    this.#target?.removeEventListener('eip6963:announceProvider', this.#announce);
    this.#target = null;
    this.#providers.clear();
    this.#listeners.clear();
    this.#disposed = true;
  }
}
