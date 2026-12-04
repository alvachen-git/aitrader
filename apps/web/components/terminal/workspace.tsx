'use client';
import { useEffect, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { TerminalSession, fundingTerms, type QuoteInterval } from '@stockperp/hyperliquid-adapter';
import { cumulativeDepth, fundingRatePercent } from '@stockperp/domain';
import { Observations } from './observations';
import { en, zh, raw, utc, statusLabel, type Language } from './copy';
import { TerminalWallet } from './wallet';
import { AccountPanel } from './account';
import { PriceChart } from './chart';
import './terminal.css';
type View = ReturnType<TerminalSession['getSnapshot']>;
const companies: Record<string, string> = { NVDA: 'NVIDIA', TSLA: 'Tesla', AMD: 'AMD' };
export function TerminalWorkspace() {
  const [language, setLanguage] = useState<Language>('en'),
    locale = useRef<Language>('en');
  const [view, setView] = useState<View | null>(null),
    [search, setSearch] = useState('');
  const session = useRef<TerminalSession | null>(null);
  const [interval, setInterval] = useState<QuoteInterval>('1m');
  const params = useParams(),
    pathname = usePathname(),
    router = useRouter();
  const dex = typeof params.dex === 'string' ? params.dex : '',
    symbol = typeof params.symbol === 'string' ? params.symbol : '';
  const t = language === 'en' ? en : zh;
  useEffect(() => {
    const controller = new TerminalSession({ locale: () => locale.current });
    session.current = controller;
    const stop = controller.subscribe(() => setView(controller.getSnapshot()));
    const injected = window as Window & { ethereum?: unknown; binancew3w?: { ethereum?: unknown } };
    if (document.hidden) void controller.setVisible(false);
    controller.start(window, injected.ethereum, injected.binancew3w?.ethereum);
    const visibility = () => {
      void controller.setVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', visibility);
    setView(controller.getSnapshot());
    return () => {
      stop();
      document.removeEventListener('visibilitychange', visibility);
      controller.dispose();
      session.current = null;
    };
  }, []);
  useEffect(() => {
    session.current?.selectRoute(pathname === '/' ? null : { dex, symbol }, interval);
  }, [dex, symbol, pathname, interval]);
  useEffect(() => {
    if (
      pathname === '/' &&
      view?.market?.discovery === 'found' &&
      view.market.protocolStatus !== 'delisted'
    )
      router.replace(
        '/trade/' +
          encodeURIComponent(view.market.key.dex) +
          '/' +
          encodeURIComponent(view.market.symbol),
        { scroll: false },
      );
  }, [pathname, view?.market, router]);
  useEffect(() => {
    locale.current = language;
    document.documentElement.lang = language;
  }, [language]);
  const routeMatches =
    pathname === '/' || (view?.route?.dex === dex && view?.route?.symbol === symbol);
  const market = routeMatches ? view?.market : null,
    quote = routeMatches && view?.interval === interval ? view?.quote : null,
    data = quote?.data;
  const active = data?.markets.find((m) => m.identity.key.coin === market?.key.coin),
    ctx = active?.context?.values;
  const book = data?.book,
    asks = cumulativeDepth(book?.data?.levels[1] ?? [])
      .slice(0, 10)
      .reverse(),
    bids = cumulativeDepth(book?.data?.levels[0] ?? []).slice(0, 10);
  const status = view?.visible === false ? t.paused : statusLabel(quote?.connection, t);
  const valid = market?.discovery === 'found' && market.protocolStatus !== 'delisted';
  const load = !view || view.discovery === 'loading';
  const chartLoading =
    !quote ||
    !data?.candles.clock.receivedAtMs ||
    !!quote.pendingBaseline.includes('candleSnapshot');
  return (
    <div className="terminal-shell">
      <header className="terminal-header">
        <Link href="/" className="terminal-brand">
          StockPerp<span>↗</span>
        </Link>
        <span className="terminal-workspace-label">{t.workspace}</span>
        <span className="terminal-network">{t.readOnly}</span>
        <div className="terminal-header-actions">
          <label className="sr-only" htmlFor="terminal-language">
            {t.language}
          </label>
          <select
            id="terminal-language"
            value={language}
            onChange={(event) => setLanguage(event.target.value as Language)}
          >
            <option value="en">EN</option>
            <option value="zh-TW">繁中</option>
          </select>
          <TerminalWallet session={session.current} wallet={view?.wallet} t={t} />
        </div>
      </header>
      <nav className="terminal-markets" aria-label={t.markets}>
        <label className="terminal-search">
          <span aria-hidden="true">⌕</span>
          <input
            aria-label={t.search}
            placeholder={t.search}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <div className="terminal-market-links">
          {view?.markets
            .filter((m) => m.symbol.toLowerCase().includes(search.toLowerCase()))
            .map((m) => (
              <Link
                prefetch={false}
                scroll={false}
                key={m.key.coin}
                href={
                  '/trade/' + encodeURIComponent(m.key.dex) + '/' + encodeURIComponent(m.symbol)
                }
                aria-current={market?.key.coin === m.key.coin ? 'page' : undefined}
              >
                <span
                  className={
                    'terminal-ticker-dot ' +
                    (m.discovery !== 'found' || m.protocolStatus === 'delisted' ? 'off' : '')
                  }
                />
                <strong>{m.symbol}</strong>
                <small>XYZ</small>
                {m.discovery !== 'found' || m.protocolStatus === 'delisted' ? (
                  <span className="terminal-unavailable-mark">—</span>
                ) : null}
              </Link>
            ))}
        </div>
        <span className="terminal-connection" data-testid="terminal-connection">
          <i className={quote?.connection === 'LIVE' ? 'is-live' : ''} />
          {status}
        </span>
      </nav>
      <main className="terminal-main">
        {view?.metrics.waitingUntilMs && (
          <p className="terminal-notice" role="status" data-testid="terminal-read-queue">
            {t.queued}
          </p>
        )}
        {load && (
          <div className="terminal-notice" role="status">
            {t.loading}…
          </div>
        )}
        {view?.discovery === 'error' && (
          <div className="terminal-notice terminal-warning" role="alert">
            {t.discoveryError}{' '}
            <button onClick={() => void session.current?.discover()}>{t.retry}</button>
          </div>
        )}
        {!load && !valid && (
          <section className="terminal-unavailable" role="status">
            <h1>{pathname === '/' ? t.noMarkets : t.unavailable}</h1>
            <p>{t.unavailableNote}</p>
            {market?.reasons.length ? <code>{market.reasons.join(' · ')}</code> : null}
            <button onClick={() => void session.current?.discover()}>{t.retry}</button>
          </section>
        )}
        {valid && (
          <>
            <section className="terminal-summary">
              <div className="terminal-instrument">
                <span className="terminal-symbol-icon">{market.symbol.slice(0, 1)}</span>
                <div>
                  <h1 data-testid="terminal-symbol">
                    {market.symbol}
                    <span> / USD</span>
                  </h1>
                  <p>{companies[market.symbol] ?? market.symbol} · XYZ PERP</p>
                </div>
              </div>
              <div className="terminal-last">
                <span>{t.last}</span>
                <strong data-testid="terminal-last">{raw(data?.trades.last?.px)}</strong>
                <small>
                  {t.latestTrade}{' '}
                  {data?.trades.lastAgeMs == null
                    ? '—'
                    : Math.floor(data.trades.lastAgeMs / 1000) + ' ' + t.sec}
                </small>
              </div>
              <div className="terminal-stat">
                <span>{t.mark}</span>
                <strong data-testid="terminal-mark">{raw(ctx?.markPx)}</strong>
                <small>{statusLabel(active?.health, t)}</small>
              </div>
              <div className="terminal-stat">
                <span>{t.oracle}</span>
                <strong data-testid="terminal-oracle">{raw(ctx?.oraclePx)}</strong>
                <small>{statusLabel(active?.health, t)}</small>
              </div>
              <div className="terminal-stat">
                <span>{t.funding}</span>
                <strong>
                  {ctx?.funding == null ? '—' : fundingRatePercent(ctx.funding) + '%'}
                </strong>
                <small>{fundingTerms(market).periodHours === 1 ? '1h' : t.unknown}</small>
              </div>
              <div className="terminal-stat">
                <span>{t.oi}</span>
                <strong>{raw(ctx?.openInterest)}</strong>
                <small>{market.symbol}</small>
              </div>
              <div className="terminal-stat">
                <span>{t.turnover}</span>
                <strong>{raw(ctx?.dayNtlVlm)}</strong>
                <small>USD</small>
              </div>
            </section>
            {quote?.error && (
              <p className="terminal-notice terminal-warning" role="status">
                {t.apiError}{' '}
                <small>
                  {t.errorCode}: {quote.error}
                </small>
              </p>
            )}
            <div className="terminal-market-workspace">
              <section className="terminal-chart-panel">
                <div className="terminal-panel-head">
                  <h2>{t.chart}</h2>
                  <div className="terminal-tabs" role="group" aria-label={t.timeframe}>
                    {(['1m', '15m', '1h'] as const).map((i) => (
                      <button aria-pressed={i === interval} key={i} onClick={() => setInterval(i)}>
                        {i}
                      </button>
                    ))}
                  </div>
                  <span className="terminal-muted">{t.priceUnit}</span>
                </div>
                <PriceChart
                  identity={market.key.coin + ':' + interval}
                  candles={data?.candles}
                  loading={chartLoading && !quote?.error}
                  interrupted={!!quote?.error}
                  language={language}
                  t={t}
                />
                <p className="terminal-source">
                  {t.observed} {utc(data?.candles.clock.receivedAtMs)} UTC · {t.sourceTime}{' '}
                  {utc(data?.candles.clock.sourceEventAtMs)} UTC{' '}
                  {data?.candles.clock.error ? ' · ' + t.chartError : ''}
                </p>
                {(quote?.historyGap || data?.candles.noTradeOrMissingBuckets) && (
                  <p className="terminal-warning">{t.gap}</p>
                )}
              </section>
              <aside className="terminal-book" aria-label={t.orderbook}>
                <div className="terminal-panel-head">
                  <h2>{t.orderbook}</h2>
                  <span className={'health-' + book?.health}>{statusLabel(book?.health, t)}</span>
                </div>
                <div className="terminal-book-head">
                  <span>{t.price} (USD)</span>
                  <span>{t.size}</span>
                  <span>{t.cumulative}</span>
                </div>
                <div
                  data-testid="terminal-orderbook"
                  data-coin={data?.coin ?? ''}
                  className={book?.health === 'fresh' ? '' : 'terminal-book-stale'}
                >
                  {asks.map((row) => (
                    <div className="terminal-book-row ask" key={row.px}>
                      <span>{row.px}</span>
                      <span>{row.sz}</span>
                      <span>{row.totalSz}</span>
                    </div>
                  ))}
                  <div className="terminal-book-mid">
                    <strong>{raw(book?.mid)}</strong>
                    <span>
                      {t.spread} {raw(book?.spread)}
                    </span>
                  </div>
                  {bids.map((row) => (
                    <div className="terminal-book-row bid" key={row.px}>
                      <span>{row.px}</span>
                      <span>{row.sz}</span>
                      <span>{row.totalSz}</span>
                    </div>
                  ))}
                </div>
                {(!book?.data || book.shape === 'empty' || book.shape === 'one_sided') && (
                  <p className="terminal-warning">
                    {book?.shape === 'empty'
                      ? t.emptyBook
                      : book?.shape === 'one_sided'
                        ? t.oneSided
                        : t.noBook}
                  </p>
                )}
                <p className="terminal-source">
                  {t.sourceTime} {utc(book?.clock.sourceEventAtMs)} UTC ·{' '}
                  {book?.ageMs == null ? '—' : Math.floor(book.ageMs / 1000) + ' ' + t.sec}
                </p>
                <p className="terminal-book-note">{t.bookNote}</p>
              </aside>
            </div>
            <section className="terminal-below-chart">
              <div className="terminal-trades">
                <div className="terminal-panel-head">
                  <h2>{t.trades}</h2>
                  <span className="terminal-muted">{t.time}</span>
                </div>
                <div className="terminal-table-scroll" tabIndex={0}>
                  <table>
                    <thead>
                      <tr>
                        <th>{t.price}</th>
                        <th>{t.size}</th>
                        <th>{t.side}</th>
                        <th>{t.time}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data?.trades.data.slice(0, 12).map((trade) => (
                        <tr key={trade.time + ':' + trade.tid}>
                          <td className={trade.side === 'B' ? 'terminal-up' : 'terminal-down'}>
                            {trade.px}
                          </td>
                          <td>{trade.sz}</td>
                          <td>{trade.side === 'B' ? t.buy : t.sell}</td>
                          <td>{utc(trade.time)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!data?.trades.data.length && (
                  <p className="terminal-muted">{chartLoading ? t.loading : t.noTrades}</p>
                )}
              </div>
              <div className="terminal-rules">
                <div className="terminal-panel-head">
                  <h2>{t.rules}</h2>
                  <span>XYZ</span>
                </div>
                <dl>
                  {[
                    [t.collateral, market.collateral?.name],
                    [t.assetId, market.assetId],
                    [t.szDecimals, market.szDecimals],
                    [t.maxLeverage, market.maxLeverage == null ? null : market.maxLeverage + '×'],
                    [
                      t.marginMode,
                      market.marginMode === 'isolated_only'
                        ? t.isolated
                        : market.marginMode === 'strict_isolated'
                          ? t.strictIsolated
                          : t.unknown,
                    ],
                    [t.protocol, t.unknown],
                  ].map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{raw(value)}</dd>
                    </div>
                  ))}
                </dl>
                <p>
                  {t.external}: <strong>{t.unknown}</strong>
                </p>
                <p className="terminal-muted">
                  {t.externalNote}{' '}
                  <a href="https://docs.trade.xyz/" target="_blank" rel="noreferrer">
                    {t.mechanism} ↗
                  </a>
                </p>
                <p className="terminal-muted">{t.fundingNote}</p>
              </div>
            </section>
          </>
        )}
        {valid && (
          <Observations
            key={market.key.coin + ':' + view?.marketRevision}
            market={market}
            quote={quote ?? null}
            language={language}
          />
        )}
        <AccountPanel view={view?.account} session={session.current} t={t} />
        <details
          className="terminal-data-details"
          data-testid="terminal-diagnostics"
          data-weight={view?.metrics.rollingMinuteWeight ?? 0}
          data-requests={view?.metrics.requests ?? 0}
          data-retries={view?.metrics.retries ?? 0}
          data-pending={view?.metrics.pending ?? 0}
          data-generation={quote?.generation ?? 0}
          data-reconnects={quote?.metrics.reconnects ?? 0}
          data-invalid-frames={quote?.metrics.invalidFrames ?? 0}
          data-timers={quote?.metrics.ownedTimers ?? 0}
          data-quote-subscriptions={quote?.activeSubscriptions ?? 0}
          data-account-subscriptions={view?.account.activeSubscriptions ?? 0}
          data-book-age={book?.ageMs ?? ''}
          data-book-health={book?.health ?? 'unavailable'}
          data-context-age={active?.ageMs ?? ''}
        >
          <summary>{t.details}</summary>
          <p>{t.statusNote}</p>
          <p>
            {t.requestBudget}: {view?.metrics.rollingMinuteWeight ?? '—'} · {t.subscriptions}:{' '}
            {quote?.activeSubscriptions ?? 0} + {view?.account.activeSubscriptions ?? 0}
          </p>
          <p>
            {t.observed} {utc(active?.clock.receivedAtMs)} UTC · {t.sourceTime}: {t.notProvided}
          </p>
        </details>
        <footer className="terminal-footer">
          <p>{t.disclaimer}</p>
          <p>{t.fee}</p>
          <span>StockPerp · V0.3 / S1-07</span>
        </footer>
      </main>
    </div>
  );
}
