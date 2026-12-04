import { translate } from '../copy';
import { useMemo, useState } from 'react';
import { orderState, type OrderUpdate } from '@stockperp/execution-client';
import type { IntentJournal } from '@stockperp/execution-domain';

export function OrderHistory({
  connected,
  coin,
  language,
  rows,
  journals,
  status,
  atLimit,
  onRefresh,
}: {
  connected: boolean;
  coin: string;
  language: 'zh' | 'en';
  rows: OrderUpdate[];
  journals: IntentJournal[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  atLimit: boolean;
  onRefresh(): void;
}) {
  const t = (zh: string, en: string) => translate(language, zh, en);
  const [filter, setFilter] = useState('all');
  const [thisMarket, setThisMarket] = useState(true);
  const [page, setPage] = useState(0);
  const labels: Record<string, string> = {
    open: t('掛單中', 'Open'),
    partially_filled: t('部分成交', 'Partially filled'),
    filled: t('已成交', 'Filled'),
    canceled: t('已撤銷', 'Canceled'),
    rejected: t('已拒絕', 'Rejected'),
    unknown: t('確認中', 'Confirming'),
    prepared: t('準備中', 'Preparing'),
    abandoned: t('未送出', 'Not sent'),
  };
  const combined = useMemo(() => {
    const result = new Map<
      string,
      {
        id: string;
        coin: string;
        oid: number | null;
        side: string;
        price: string;
        size: string;
        time: number;
        state: string;
      }
    >();
    for (const j of journals)
      for (const i of j.intents) {
        const key = i.oid === null ? i.clientIntentId : `${i.seed.reference.key.coin}:${i.oid}`;
        const canceled = j.cancels.some(
          (c) =>
            c.oid === i.oid &&
            c.reference.key.coin === i.seed.reference.key.coin &&
            c.phase === 'canceled',
        );
        result.set(key, {
          id: key,
          coin: i.seed.reference.key.coin,
          oid: i.oid,
          side: i.seed.draft.side === 'buy' ? 'B' : 'A',
          price: i.seed.draft.price,
          size: i.seed.draft.quantity,
          time: i.updatedAtMs,
          state: canceled && i.phase !== 'filled' ? 'canceled' : i.phase,
        });
      }
    for (const row of rows) {
      const key = `${row.order.coin}:${row.order.oid}`,
        local = result.get(key),
        state = orderState(row);
      if (
        local &&
        ['filled', 'canceled', 'rejected'].includes(local.state) &&
        ['open', 'partially_filled', 'unknown'].includes(state)
      )
        continue;
      result.set(key, {
        id: key,
        coin: row.order.coin,
        oid: row.order.oid,
        side: row.order.side,
        price: row.order.limitPx,
        size: row.order.origSz,
        time: row.statusTimestamp,
        state,
      });
    }
    return [...result.values()].sort((a, b) => b.time - a.time);
  }, [rows, journals]);
  const filtered = combined.filter(
    (r) => (!thisMarket || r.coin === coin) && (filter === 'all' || r.state === filter),
  );
  const last = Math.max(0, Math.ceil(filtered.length / 50) - 1),
    current = Math.min(page, last);
  return (
    <>
      <div className="sp-history-controls">
        <div
          className="sp-history-filters"
          role="group"
          aria-label={t('訂單狀態篩選', 'Order status filter')}
        >
          {['all', 'canceled', 'filled', 'rejected'].map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key);
                setPage(0);
              }}
            >
              {key === 'all' ? t('全部', 'All') : labels[key]}
            </button>
          ))}
        </div>
        <label>
          <input
            type="checkbox"
            checked={thisMarket}
            onChange={(e) => {
              setThisMarket(e.target.checked);
              setPage(0);
            }}
          />
          {t('僅此市場', 'This market')}
        </label>
        <button disabled={!connected || status === 'loading'} onClick={onRefresh}>
          {status === 'loading' ? t('更新中…', 'Updating…') : t('更新訂單', 'Refresh orders')}
        </button>
      </div>
      {status === 'error' && (
        <p role="status" className="notice">
          {t(
            '訂單歷史更新失敗，已保留可用記錄。請稍後重試。',
            'Could not update order history. Available records are retained; please retry.',
          )}
        </p>
      )}
      {!connected ? (
        <p className="sp-empty">
          {t('連接錢包後查看歷史訂單。', 'Connect your wallet to view order history.')}
        </p>
      ) : filtered.length ? (
        <div className="table-scroll">
          <table className="sp-fills-table">
            <thead>
              <tr>
                <th>{t('更新時間 (UTC)', 'Updated (UTC)')}</th>
                <th>{t('市場', 'Market')}</th>
                <th>{t('方向', 'Side')}</th>
                <th>{t('限價', 'Limit price')}</th>
                <th>{t('委託數量', 'Order size')}</th>
                <th>{t('狀態', 'Status')}</th>
                <th>{t('訂單編號', 'Order ID')}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(current * 50, (current + 1) * 50).map((r) => (
                <tr key={r.id} data-testid="order-history-row" data-state={r.state}>
                  <td>{new Date(r.time).toISOString().replace('T', ' ').slice(0, 19)}</td>
                  <td>{r.coin}</td>
                  <td className={r.side === 'B' ? 'sp-positive' : 'sp-negative'}>
                    {r.side === 'B' ? t('買入', 'Buy') : t('賣出', 'Sell')}
                  </td>
                  <td>{r.price}</td>
                  <td>{r.size}</td>
                  <td>{labels[r.state] ?? t('待核對', 'Unverified')}</td>
                  <td>{r.oid ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sp-empty">
          {status === 'loading'
            ? t('正在讀取歷史訂單…', 'Loading order history…')
            : status === 'error'
              ? t('暫時無法確認歷史訂單。', 'Order history is unavailable.')
              : t('沒有符合條件的訂單。', 'No matching orders.')}
        </p>
      )}
      {connected && (
        <div className="sp-history-pagination">
          <span className="muted">
            {t(
              '含已撤銷、成交與拒絕的委託；交易所提供最近最多 2,000 筆，並保留本站記錄。',
              'Includes canceled, filled and rejected orders; the exchange provides up to 2,000 recent orders, alongside local records.',
            )}
            {atLimit &&
              t(' 更早記錄請至官方測試網查詢。', ' Check the official testnet for older records.')}
          </span>
          {last > 0 && (
            <div>
              <button disabled={current === 0} onClick={() => setPage(current - 1)}>
                {t('上一頁', 'Previous')}
              </button>
              <span>
                {current + 1} / {last + 1}
              </span>
              <button disabled={current === last} onClick={() => setPage(current + 1)}>
                {t('下一頁', 'Next')}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
