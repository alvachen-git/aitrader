'use client';
import { translate } from '../copy';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Cross2Icon } from '@radix-ui/react-icons';
import { addExact } from '@stockperp/execution-domain';
import type { MarketSnapshot } from '@stockperp/execution-client';

export function DepthPanel({
  snapshot,
  language,
  onClose,
  onPrice,
  busy,
}: {
  snapshot: MarketSnapshot;
  language: 'zh' | 'en';
  onClose(): void;
  onPrice(price: string): void;
  busy: boolean;
}) {
  const [tab, setTab] = useState<'book' | 'trades'>('book');
  const host = useRef<HTMLDivElement>(null);
  const [rowCount, setRowCount] = useState(5);
  useEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const rowHeight = entry.contentRect.width > 250 ? 44 : 27;
      // Keep both best prices on screen; use more levels when the chart is taller.
      setRowCount(
        Math.max(1, Math.min(10, Math.floor((entry.contentRect.height - 200) / (2 * rowHeight)))),
      );
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  const t = (zh: string, en: string) => translate(language, zh, en);
  const book = snapshot.book;
  function levels(side: 0 | 1) {
    let total = '0';
    const rows = (book?.levels[side] ?? []).slice(0, rowCount).map((r) => {
      total = addExact(total, r.sz);
      return { ...r, total };
    });
    const maximum = Number(total);
    if (side === 1) rows.reverse();
    return rows.length ? (
      rows.map((r) => (
        <button
          key={r.px}
          className={'sp-depth-row ' + (side === 0 ? 'sp-positive' : 'sp-negative')}
          style={
            {
              '--depth': `${maximum > 0 ? (Number(r.total) / maximum) * 100 : 0}%`,
            } as CSSProperties
          }
          disabled={busy || snapshot.bookStale}
          onClick={() => onPrice(r.px)}
          aria-label={t('填入限價 ', 'Use limit price ') + r.px}
        >
          <span>{r.px}</span>
          <span>{r.sz}</span>
          <span>{r.total}</span>
        </button>
      ))
    ) : (
      <p className="sp-depth-empty">
        {t(side === 0 ? '暫無買盤' : '暫無賣盤', side === 0 ? 'No bids' : 'No asks')}
      </p>
    );
  }
  return (
    <div ref={host} className="sp-depth" data-testid="depth-panel">
      <header className="sp-depth-heading">
        <div
          role="tablist"
          aria-label={t('市場深度', 'Market depth')}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next =
              event.key === 'Home'
                ? 'book'
                : event.key === 'End'
                  ? 'trades'
                  : tab === 'book'
                    ? 'trades'
                    : 'book';
            setTab(next);
            event.currentTarget
              .querySelector<HTMLButtonElement>('#depth-' + next + '-tab')
              ?.focus();
          }}
        >
          <button
            role="tab"
            id="depth-book-tab"
            aria-controls="depth-book"
            aria-selected={tab === 'book'}
            tabIndex={tab === 'book' ? 0 : -1}
            onClick={() => setTab('book')}
          >
            {t('盤口', 'Book')}
          </button>
          <button
            role="tab"
            id="depth-trades-tab"
            aria-controls="depth-trades"
            aria-selected={tab === 'trades'}
            tabIndex={tab === 'trades' ? 0 : -1}
            onClick={() => setTab('trades')}
          >
            {t('市場成交', 'Trades')}
          </button>
        </div>
        <button
          className="sp-depth-close"
          onClick={onClose}
          aria-label={t('關閉盤口', 'Close depth')}
        >
          <Cross2Icon />
        </button>
      </header>
      {tab === 'book' ? (
        <section role="tabpanel" id="depth-book" aria-labelledby="depth-book-tab">
          <div className="sp-depth-columns">
            <span>{t('價格', 'Price')} USD</span>
            <span>{t('數量', 'Size')}</span>
            <span>{t('累計', 'Total')}</span>
          </div>
          {snapshot.bookStale && (
            <p className="sp-depth-warning" role="status">
              {book
                ? t('資料已陳舊 · 暫停填價', 'Stale · price selection paused')
                : t('正在連接盤口', 'Connecting to book')}
            </p>
          )}
          {levels(1)}
          <div className="sp-depth-mid">
            <strong>{snapshot.trades[0]?.px ?? '—'}</strong>
            <small>{t('最新成交', 'Last trade')}</small>
          </div>
          {levels(0)}
          <p className="sp-depth-note">
            {t('點擊價格填入限價', 'Select a price to fill your limit')}
          </p>
        </section>
      ) : (
        <section role="tabpanel" id="depth-trades" aria-labelledby="depth-trades-tab">
          <p className="sp-depth-note">
            {t('市場最近 100 筆 · 非個人成交', 'Latest 100 market trades · not your fills')}
          </p>
          {snapshot.tradesGap && (
            <p className="sp-depth-warning">
              {t('斷線期間可能有缺口', 'May contain a reconnect gap')}
            </p>
          )}
          <div className="sp-depth-columns">
            <span>{t('價格', 'Price')}</span>
            <span>{t('數量', 'Size')}</span>
            <span>UTC</span>
          </div>
          {snapshot.trades.length ? (
            snapshot.trades.map((r) => (
              <div
                className={'sp-depth-trade ' + (r.side === 'B' ? 'sp-positive' : 'sp-negative')}
                key={r.coin + '/' + r.time + '/' + r.tid}
              >
                <span>{r.px}</span>
                <span>{r.sz}</span>
                <time>{new Date(r.time).toISOString().slice(11, 19)}</time>
              </div>
            ))
          ) : (
            <p className="sp-depth-empty">{t('暫無近期成交', 'No recent market trades')}</p>
          )}
        </section>
      )}
    </div>
  );
}
