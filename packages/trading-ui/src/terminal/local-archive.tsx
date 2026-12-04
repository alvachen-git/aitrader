import { translate } from '../copy';
import { useEffect, useRef, useState } from 'react';
import type { BrowserIntentJournal } from '@stockperp/execution-client';
import type { ArchiveCursor, ArchivePage } from '../../../execution-client/src/indexed-journal';

export function LocalArchive({
  journal,
  account,
  language,
}: {
  journal: BrowserIntentJournal;
  account: string;
  language: 'zh' | 'en';
}) {
  const t = (zh: string, en: string) => translate(language, zh, en);
  const [data, setData] = useState<ArchivePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cursors, setCursors] = useState<(ArchiveCursor | null)[]>([null]);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [account, journal],
  );
  async function load(next = cursors) {
    const id = ++generation.current;
    setLoading(true);
    setFailed(false);
    try {
      const page = await journal.archive(account, next.at(-1) ?? null);
      if (generation.current !== id) return;
      setData(page);
      setCursors(next);
    } catch {
      if (generation.current === id) setFailed(true);
    } finally {
      if (generation.current === id) setLoading(false);
    }
  }
  const labels: Record<string, string> = {
    prepared: t('準備中', 'Preparing'),
    unknown: t('待核對', 'Unverified'),
    open: t('掛單中', 'Open'),
    partially_filled: t('部分成交', 'Partially filled'),
    filled: t('已成交', 'Filled'),
    canceled: t('已撤銷', 'Canceled'),
    rejected: t('已拒絕', 'Rejected'),
    abandoned: t('未送出', 'Not sent'),
  };
  return (
    <details
      className="sp-recovery-details"
      onToggle={(e) => {
        if (e.currentTarget.open && !data && !loading) void load([null]);
      }}
    >
      <summary>{t('本站完整記錄', 'All local records')}</summary>
      <p className="muted">
        {t(
          '保留此瀏覽器的下單與撤單記錄，包含較早的已結束訂單。',
          'Orders and cancellations saved in this browser, including older completed records.',
        )}
      </p>
      {failed && (
        <p role="status">
          {t(
            '讀取失敗，記錄未刪除。請重試。',
            'Could not load records. They are retained; please retry.',
          )}
        </p>
      )}
      {data && (
        <div className="table-scroll">
          <table className="sp-fills-table">
            <thead>
              <tr>
                <th>{t('時間 (UTC)', 'Time (UTC)')}</th>
                <th>{t('市場', 'Market')}</th>
                <th>{t('操作', 'Action')}</th>
                <th>{t('狀態', 'Status')}</th>
                <th>{t('訂單編號', 'Order ID')}</th>
              </tr>
            </thead>
            <tbody>
              {data.records.map((r) => (
                <tr key={r.key} data-testid="archive-row">
                  <td>{new Date(r.time).toISOString().replace('T', ' ').slice(0, 19)}</td>
                  <td>
                    {'seed' in r.data ? r.data.seed.reference.key.coin : r.data.reference.key.coin}
                  </td>
                  <td>
                    {'seed' in r.data
                      ? (r.data.seed.draft.side === 'buy' ? t('買入', 'Buy') : t('賣出', 'Sell')) +
                        ' ' +
                        r.data.seed.draft.quantity +
                        ' @ ' +
                        r.data.seed.draft.price
                      : t('撤單', 'Cancel')}
                  </td>
                  <td>{labels[r.data.phase]}</td>
                  <td>{r.data.oid ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.records.length === 0 && <p>{t('尚無本站記錄。', 'No local records yet.')}</p>}
      <div className="sp-history-pagination">
        <button disabled={loading} onClick={() => void load([null])}>
          {loading ? t('讀取中…', 'Loading…') : t('更新記錄', 'Refresh records')}
        </button>
        <button
          disabled={loading || cursors.length <= 1}
          onClick={() => void load(cursors.slice(0, -1))}
        >
          {t('上一頁', 'Previous')}
        </button>
        <span>{cursors.length}</span>
        <button
          disabled={loading || !data?.cursor}
          onClick={() => {
            if (data?.cursor) void load([...cursors, data.cursor]);
          }}
        >
          {t('下一頁', 'Next')}
        </button>
      </div>
    </details>
  );
}
