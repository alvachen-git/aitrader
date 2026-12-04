import { S1_MARKET_CANDIDATES, type MarketRecord } from '@stockperp/domain';
import { MarketRegistry } from './markets/registry';
import { S1ReadScheduler } from './s1-reader';
import { QuoteSession } from './quotes/session';
import { AccountSession } from './account/session';
import { WalletController } from './wallet/controller';
import { BinanceQrProvider, BINANCE_QR_ID } from './wallet/binance-qr';
import { quoteCoinSchema, type QuoteInterval } from './quotes/protocol';
import type { QuoteSocketFactory } from './quotes/socket';

export type TerminalRoute = { dex: string; symbol: string } | null;
/** Shared owner across terminal routes: one HTTP budget, one public and one account session.
 * Separate physical sockets retain generation isolation; they are paused/disposed together.
 */
export class TerminalSession {
  readonly scheduler: S1ReadScheduler;
  readonly wallet = new WalletController();
  readonly account: AccountSession;
  #quotes: QuoteSession | null = null;
  #registry: MarketRegistry | null = null;
  #route: TerminalRoute = null;
  #interval: QuoteInterval = '1m';
  #market: MarketRecord | null = null;
  #discovery: 'loading' | 'ready' | 'error' = 'loading';
  #discoveryError: string | null = null;
  #discoveryController: AbortController | null = null;
  #generation = 0;
  #visible = true;
  #disposed = false;
  #started = false;
  #stops: (() => void)[] = [];
  #listeners = new Set<() => void>();
  #priorChain: string | null = null;
  constructor(
    readonly options: {
      scheduler?: S1ReadScheduler;
      quoteSocketFactory?: QuoteSocketFactory;
      accountSocketFactory?: QuoteSocketFactory;
      locale?: () => 'en' | 'zh-TW';
    } = {},
  ) {
    this.scheduler = options.scheduler ?? new S1ReadScheduler();
    this.account = new AccountSession({
      reader: this.scheduler.account,
      ...(options.accountSocketFactory ? { socketFactory: options.accountSocketFactory } : {}),
    });
    this.#stops.push(this.account.subscribe(() => this.#notify()));
    this.#stops.push(
      this.wallet.subscribe(() => {
        const wallet = this.wallet.getSnapshot();
        this.account.setAccount(wallet.status === 'connected' ? wallet.address : null);
        if (wallet.address && this.#priorChain !== null && wallet.chainId !== this.#priorChain)
          this.account.refresh();
        this.#priorChain = wallet.chainId;
        this.#notify();
      }),
    );
  }
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #notify() {
    if (!this.#disposed) for (const listener of this.#listeners) listener();
  }
  start(target: EventTarget, legacy?: unknown, binance?: unknown) {
    if (this.#started || this.#disposed) return;
    this.#started = true;
    this.wallet.start(target, legacy, binance);
    const qr = new BinanceQrProvider(this.options.locale);
    this.wallet.addRemoteWallet(
      { id: BINANCE_QR_ID, name: 'Binance Wallet · App QR', rdns: 'com.binance.wallet' },
      qr,
      () => qr.endSession(),
    );
    if (this.#visible) void this.discover();
  }
  async discover() {
    if (this.#disposed || !this.#visible) return;
    this.#discoveryController?.abort();
    const controller = new AbortController();
    this.#discoveryController = controller;
    const generation = ++this.#generation;
    this.#discovery = 'loading';
    this.#discoveryError = null;
    this.#notify();
    try {
      const dexs = await this.scheduler.public.request({ type: 'perpDexs' }, controller.signal);
      const spot = await this.scheduler.public.request({ type: 'spotMeta' }, controller.signal);
      if (dexs.response.type !== 'perpDexs' || spot.response.type !== 'spotMeta')
        throw new Error('METADATA_INVALID');
      const pair = dexs.response.data.some((row) => row?.value?.name === 'xyz')
        ? await this.scheduler.public.request(
            { type: 'metaAndAssetCtxs', dex: 'xyz' },
            controller.signal,
          )
        : null;
      if (pair && pair.response.type !== 'metaAndAssetCtxs') throw new Error('METADATA_INVALID');
      const registry = await MarketRegistry.create({
        perpDexs: dexs.response,
        spotMeta: spot.response,
        sources:
          pair?.response.type === 'metaAndAssetCtxs'
            ? [{ dex: 'xyz', response: pair.response, receivedAtMs: pair.receivedAtMs }]
            : [],
      });
      if (this.#disposed || generation !== this.#generation || controller.signal.aborted) return;
      this.#registry = registry;
      this.#discovery = 'ready';
      this.#quotes?.dispose();
      this.#quotes = new QuoteSession({
        reader: this.scheduler.public,
        initialRegistry: { registry, receivedAtMs: Date.now() },
        ...(this.options.quoteSocketFactory
          ? { socketFactory: this.options.quoteSocketFactory }
          : {}),
      });
      this.#quotes.setVisible(this.#visible);
      this.#quotes.subscribe(() => {
        this.#registry = this.#quotes?.registry ?? this.#registry;
        this.#market = this.#resolve();
        this.#notify();
      });
      this.#applyRoute();
    } catch {
      if (this.#disposed || generation !== this.#generation || controller.signal.aborted) return;
      this.#discovery = 'error';
      this.#discoveryError = 'METADATA_UNAVAILABLE';
      this.#notify();
    }
  }
  #resolve() {
    if (!this.#registry) return null;
    if (!this.#route)
      return (
        this.#registry
          .candidates()
          .find((m) => m.discovery === 'found' && m.protocolStatus !== 'delisted') ?? null
      );
    const record = this.#registry.resolveRoute(this.#route.dex, this.#route.symbol);
    return record &&
      record.key.dex === 'xyz' &&
      S1_MARKET_CANDIDATES.some((s) => s === record.symbol)
      ? record
      : null;
  }
  selectRoute(route: TerminalRoute, interval: QuoteInterval = this.#interval) {
    if (this.#disposed) return;
    this.#route = route;
    this.#interval = interval;
    this.#applyRoute();
  }
  #applyRoute() {
    this.#market = this.#resolve();
    const m = this.#market;
    if (m && m.discovery === 'found' && m.protocolStatus !== 'delisted') {
      const coin = quoteCoinSchema.parse(m.key.coin);
      this.account.select(coin);
      this.#quotes?.select(coin, this.#interval);
    } else this.#quotes?.stop();
    this.#notify();
  }
  async setVisible(visible: boolean) {
    if (this.#disposed || visible === this.#visible) return;
    this.#visible = visible;
    if (!visible) {
      this.#generation++;
      this.#discoveryController?.abort();
      this.#quotes?.setVisible(false);
      this.account.setVisible(false);
    } else {
      const generation = ++this.#generation;
      // A hidden tab may have changed wallet address; recheck before resuming account reads.
      await this.wallet.recheck();
      if (this.#disposed || !this.#visible || generation !== this.#generation) return;
      this.account.setVisible(true);
      this.#quotes?.setVisible(true);
      if (!this.#quotes || this.#discovery !== 'ready') void this.discover();
    }
    this.#notify();
  }
  getSnapshot() {
    const quote = this.#quotes?.getSnapshot() ?? null;
    const validQuote =
      this.#market?.discovery === 'found' &&
      this.#market.protocolStatus !== 'delisted' &&
      quote?.selection?.coin === this.#market.key.coin &&
      quote.selection.interval === this.#interval;
    return {
      discovery: this.#discovery,
      error: this.#discoveryError,
      route: this.#route,
      interval: this.#interval,
      market: this.#market,
      marketRevision: this.#registry?.revision ?? null,
      markets: this.#registry?.candidates() ?? [],
      quote: validQuote ? quote : null,
      wallet: this.wallet.getSnapshot(),
      account: this.account.getSnapshot(),
      visible: this.#visible,
      metrics: this.scheduler.metrics,
    };
  }
  dispose() {
    this.#disposed = true;
    this.#generation++;
    this.#discoveryController?.abort();
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.wallet.dispose();
    this.account.dispose();
    this.#quotes?.dispose();
    this.scheduler.dispose();
    this.#listeners.clear();
  }
}
