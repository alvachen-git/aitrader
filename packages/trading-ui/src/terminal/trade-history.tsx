import { translate } from '../copy';
import type { ExecutionTrading } from '@stockperp/execution-client';
import { multiplyExact } from '@stockperp/execution-domain';

export function TradeHistory({
  connected,
  coin,
  language,
  recent,
  status,
  onRefresh,
}: {
  connected: boolean;
  coin: string;
  language: 'zh' | 'en';
  recent: Awaited<ReturnType<ExecutionTrading['recentFills']>> | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  onRefresh(): void;
}) {
  const t = (zh: string, en: string) => translate(language, zh, en);
  const rows = recent?.rows.filter((fill) => fill.coin === coin) ?? [];
  return (
    <>
      <div className="sp-fills-heading">
        <p className="muted">{t('此市場的交易所成交明細', 'Exchange fills for this market')}</p>
        <button disabled={!connected || status === 'loading'} onClick={onRefresh}>
          {status === 'loading' ? t('更新中…', 'Updating…') : t('更新成交', 'Refresh trades')}
        </button>
      </div>
      {!connected ? (
        <p className="sp-empty">
          {t('連接錢包後查看成交記錄。', 'Connect your wallet to view trades.')}
        </p>
      ) : (
        <>
          {status === 'error' && (
            <p role="status" className="notice">
              {recent
                ? t(
                    '更新失敗，以下保留上次成交記錄。請稍後重試。',
                    'Update failed. Previous trades are shown below; please retry.',
                  )
                : t(
                    '暫時無法讀取成交記錄，請重試。',
                    'Trade history is unavailable. Please retry.',
                  )}
            </p>
          )}
          {!recent && status === 'loading' && (
            <p className="sp-empty">{t('正在讀取成交記錄…', 'Loading trades…')}</p>
          )}
          {recent && !rows.length && (
            <p className="sp-empty">
              {t('最近成交中沒有此市場的記錄。', 'No trades for this market in recent history.')}
            </p>
          )}
          {rows.length > 0 && (
            <div className="table-scroll">
              <table className="sp-fills-table">
                <thead>
                  <tr>
                    <th>{t('成交時間 (UTC)', 'Time (UTC)')}</th>
                    <th>{t('市場', 'Market')}</th>
                    <th>{t('方向', 'Side')}</th>
                    <th>{t('成交價', 'Price')}</th>
                    <th>{t('數量', 'Size')}</th>
                    <th>{t('成交金額 (USD)', 'Value (USD)')}</th>
                    <th>{t('手續費', 'Fee')}</th>
                    <th>{t('訂單編號', 'Order ID')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((fill) => (
                    <tr key={`${fill.coin}:${fill.oid}:${fill.tid}`} data-testid="fill-row">
                      <td>
                        <time dateTime={new Date(fill.time).toISOString()}>
                          {new Date(fill.time).toISOString().replace('T', ' ').slice(0, 19)}
                        </time>
                      </td>
                      <td>{fill.coin}</td>
                      <td className={fill.side === 'B' ? 'sp-positive' : 'sp-negative'}>
                        {fill.side === 'B' ? t('買入', 'Buy') : t('賣出', 'Sell')}
                      </td>
                      <td>{fill.px}</td>
                      <td>{fill.sz}</td>
                      <td>{multiplyExact(fill.px, fill.sz)}</td>
                      <td>
                        {fill.fee} {fill.feeToken}
                      </td>
                      <td>{fill.oid}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {recent && (
            <p className="muted sp-fills-scope">
              {t(
                '顯示帳戶最近最多 2,000 筆成交中的此市場記錄，包含在其他介面下的訂單。',
                'Shows this market from the account’s latest 2,000 fills, including orders placed elsewhere.',
              )}
              {recent.atLimit &&
                ' ' +
                  t('更早記錄請到官方測試網查看。', 'See the official testnet for older history.')}
            </p>
          )}
        </>
      )}
    </>
  );
}
