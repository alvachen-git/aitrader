import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { createTestnetWalletProvider, type WalletReadProvider } from './policy';
import type { InjectedProvider } from './controller';

export const BINANCE_QR_ID = 'binance-qr';
export const BINANCE_CHANNEL = `stockperp-binance-${EXECUTION_PROFILE.network}-sign-v1`;
type Listener = (...args: unknown[]) => void;

/** The SDK lives in a disposable browsing context, including its relay sockets and timers. */
export class BinanceQrProvider implements InjectedProvider {
  constructor(readonly locale: () => 'en' | 'zh-TW' = () => 'zh-TW') {}
  readonly #events = new Map<string, Set<Listener>>();
  readonly #pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  #id = 0;
  #dialog: HTMLDialogElement | null = null;
  #frame: HTMLIFrameElement | null = null;
  #stop: (() => void) | null = null;
  #ready = false;
  #queue: (() => void)[] = [];
  on(event: string, listener: Listener) {
    const listeners = this.#events.get(event) ?? new Set();
    listeners.add(listener);
    this.#events.set(event, listeners);
  }
  removeListener(event: string, listener: Listener) {
    this.#events.get(event)?.delete(listener);
  }
  #emit(event: string, ...args: unknown[]) {
    for (const listener of this.#events.get(event) ?? []) listener(...args);
  }
  request(input: Parameters<WalletReadProvider['request']>[0]): Promise<unknown> {
    // Guard at the bridge as well as the controller. Never forward arbitrary wallet RPC.
    return createTestnetWalletProvider({ request: (args) => this.#request(args) }).request(input);
  }
  async #request(input: Parameters<WalletReadProvider['request']>[0]) {
    const { method, params } = input;
    if (!this.#frame) {
      if (method !== 'eth_requestAccounts') throw new Error('WALLET_NOT_CONNECTED');
      this.#open();
    }
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      const send = () =>
        this.#frame?.contentWindow?.postMessage(
          { channel: BINANCE_CHANNEL, type: 'request', id, method, params },
          location.origin,
        );
      if (this.#ready) send();
      else this.#queue.push(send);
    });
  }
  #open() {
    const dialog = document.createElement('dialog');
    dialog.className = 'binance-dialog';
    const english = this.locale() === 'en';
    dialog.setAttribute(
      'aria-label',
      english ? 'Binance Wallet QR connection' : 'Binance Wallet 掃碼連接',
    );
    const heading = document.createElement('p');
    heading.textContent = english
      ? 'Scan with Binance App wallet · Read address only'
      : '使用幣安 App 錢包掃碼 · 僅讀取地址';
    const cancel = document.createElement('button');
    cancel.textContent = english ? 'Cancel QR connection' : '取消掃碼';
    cancel.type = 'button';
    const close = () => {
      this.#emit('disconnect');
      this.endSession();
    };
    cancel.onclick = close;
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });
    const frame = document.createElement('iframe');
    frame.title = 'Binance Wallet 官方連接視窗';
    frame.src = '/wallet/binance?lang=' + this.locale();
    frame.setAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-top-navigation-by-user-activation allow-popups',
    );
    dialog.append(heading, cancel, frame);
    this.#dialog = dialog;
    this.#frame = frame;
    const message = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || data.channel !== BINANCE_CHANNEL) return;
      if (data.type === 'ready' && !this.#ready) {
        this.#ready = true;
        for (const send of this.#queue.splice(0)) send();
      } else if (data.type === 'response' && Number.isSafeInteger(data.id)) {
        const pending = this.#pending.get(data.id);
        if (!pending) return;
        this.#pending.delete(data.id);
        if (data.error) pending.reject({ code: data.code });
        else {
          if (data.connected) dialog.close();
          pending.resolve(data.result);
        }
      } else if (
        data.type === 'event' &&
        ['accountsChanged', 'chainChanged', 'disconnect'].includes(data.event)
      ) {
        this.#emit(data.event, data.value);
      }
    };
    window.addEventListener('message', message);
    this.#stop = () => window.removeEventListener('message', message);
    document.body.append(dialog);
    dialog.showModal();
  }
  endSession() {
    this.#stop?.();
    this.#stop = null;
    for (const pending of this.#pending.values()) pending.reject({ code: 100001 });
    this.#pending.clear();
    this.#queue = [];
    this.#ready = false;
    const frame = this.#frame,
      dialog = this.#dialog;
    this.#frame = null;
    this.#dialog = null;
    if (!frame || !dialog) return;
    dialog.close();
    // Give an established session a chance to notify the wallet. Always tear down locally,
    // including a pending connection for which SDK.disconnect() is a no-op.
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('message', disposed);
      dialog.remove();
    };
    const disposed = (event: MessageEvent) => {
      if (
        event.source === frame.contentWindow &&
        event.origin === location.origin &&
        event.data?.channel === BINANCE_CHANNEL &&
        event.data?.type === 'disposed'
      )
        done();
    };
    window.addEventListener('message', disposed);
    const timer = setTimeout(done, 500);
    frame.contentWindow?.postMessage(
      { channel: BINANCE_CHANNEL, type: 'dispose' },
      location.origin,
    );
  }
}
