'use client';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { translate } from '../copy';
import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Cross2Icon } from '@radix-ui/react-icons';
import type { DraftInput, IntentJournal } from '@stockperp/execution-domain';
import type {
  BatchPreview,
  BatchResult,
  OperationObserver,
  ExecutionTrading,
} from '@stockperp/execution-client';

type Mode = 'order' | 'cancel' | 'result' | null;
export type BatchLifecycle = {
  observe: OperationObserver;
  finish(result?: BatchResult, error?: unknown): void;
};
export function BatchTicket({
  service,
  coin,
  draft,
  language,
  ready,
  mode,
  setMode,
  selected,
  journals,
  errorText,
  begin,
  cancelOnly = false,
}: {
  cancelOnly?: boolean;
  service: ExecutionTrading;
  coin: string;
  draft: DraftInput;
  language: 'zh' | 'en';
  ready: boolean;
  mode: Mode;
  setMode(mode: Mode): void;
  selected: { oid: number; draft: DraftInput }[];
  journals: IntentJournal[];
  errorText(code: string): string;
  begin(kind: 'order' | 'cancel', drafts: DraftInput[], oids: number[]): BatchLifecycle;
}) {
  const t = (zh: string, en: string) => translate(language, zh, en);
  const [rows, setRows] = useState<DraftInput[]>([
    { ...draft, reduceOnly: false },
    { ...draft, reduceOnly: false },
  ]);
  const [paste, setPaste] = useState('');
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<BatchResult | null>(null);
  const [queueId, setQueueId] = useState<string | null>(null);
  const [count, setCount] = useState(0);
  const running = useRef(false),
    alive = useRef(true),
    review = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      review.current?.abort();
    };
  }, []);
  const latestIntents = new Map(
    journals.flatMap((j) => j.intents).map((i) => [i.clientIntentId, i]),
  );
  const latestCancels = new Map(journals.flatMap((j) => j.cancels).map((c) => [c.id, c]));
  const results = result
    ? [
        ...result.intents.map((i) => latestIntents.get(i.clientIntentId) ?? i),
        ...result.cancels.map((c) => latestCancels.get(c.id) ?? c),
      ]
    : [];
  const labels: Record<string, string> = {
    queued: t('已加入佇列', 'Queued'),
    checking: t('核對中', 'Checking'),
    prepared: t('已準備', 'Prepared'),
    signing: t('簽名中', 'Signing'),
    sending: t('送出中', 'Sending'),
    receipt: t('已收到逐筆回覆', 'Responses received'),
    throttled: t('等待請求額度', 'Waiting for request capacity'),
    unknown: t('待核對', 'Unverified'),
    open: t('掛單中', 'Open'),
    filled: t('已成交', 'Filled'),
    partially_filled: t('部分成交', 'Partially filled'),
    canceled: t('已撤銷', 'Canceled'),
    rejected: t('已拒絕', 'Rejected'),
    abandoned: t('未送出', 'Not sent'),
  };
  function message(e: unknown) {
    const code = e instanceof Error ? e.message : 'REQUEST_FAILED';
    const row = /^BATCH_ROW_(\d+):(.+)$/.exec(code);
    return row
      ? `${t('第 ', 'Row ')}${row[1]}${t(' 筆：', ': ')}${errorText(row[2]!)}`
      : errorText(code);
  }
  function edit(index: number, patch: Partial<DraftInput>) {
    setPreview(null);
    setError('');
    setRows((old) => old.map((r, n) => (n === index ? { ...r, ...patch } : r)));
  }
  async function check() {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setError('');
    const controller = new AbortController();
    review.current = controller;
    try {
      const p = await service.previewBatch(coin, rows, controller.signal);
      if (alive.current) setPreview(p);
    } catch (e) {
      if (alive.current && !controller.signal.aborted) setError(message(e));
    } finally {
      running.current = false;
      if (alive.current) setPending(false);
    }
  }
  async function send(kind: 'order' | 'cancel') {
    if (running.current || !ready || (kind === 'order' && !preview)) return;
    running.current = true;
    setPending(true);
    setError('');
    setResult(null);
    setProgress('queued');
    setQueueId(null);
    const drafts =
      kind === 'order' ? preview!.rows.map((r) => r.draft) : selected.map((r) => r.draft);
    const oids = kind === 'cancel' ? selected.map((r) => r.oid) : [];
    const lifecycle = begin(kind, drafts, oids);
    setCount(drafts.length);
    setMode('result');
    let receipt: BatchResult | undefined, failure: unknown;
    try {
      const observe: OperationObserver = (p) => {
        lifecycle.observe(p);
        if (alive.current) {
          setProgress(p.stage);
          if (p.queueId) setQueueId(p.queueId);
        }
      };
      receipt =
        kind === 'order'
          ? await service.submitBatch(preview!, observe)
          : await service.cancelBatch(coin, oids, observe);
      if (alive.current) setResult(receipt);
    } catch (e) {
      failure = e;
      if (alive.current) setError(message(e));
    } finally {
      lifecycle.finish(receipt, failure);
      running.current = false;
      if (alive.current) {
        setPending(false);
        setPreview(null);
      }
    }
  }
  function importRows() {
    const parsed = paste
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim().split(/[,\t ]+/));
    if (
      parsed.length < 2 ||
      parsed.length > EXECUTION_PROFILE.maxBatchOrders ||
      parsed.some(
        (r) =>
          r.length !== 3 ||
          !['buy', 'sell', '買入', '賣出'].includes(r[0]!) ||
          !/^\d+(\.\d+)?$/.test(r[1]!) ||
          !/^\d+(\.\d+)?$/.test(r[2]!),
      )
    ) {
      setError(
        t(
          '請輸入 2–100 行，每行為 buy 或 sell、限價、數量。',
          'Enter 2–100 lines: buy or sell, limit price, size.',
        ),
      );
      return;
    }
    setRows(
      parsed.map((r) => ({
        side: ['buy', '買入'].includes(r[0]!) ? 'buy' : 'sell',
        price: r[1]!,
        quantity: r[2]!,
        reduceOnly: false,
      })),
    );
    setPreview(null);
    setError('');
    setPaste('');
  }
  return (
    <>
      {!cancelOnly && (
        <button
          className="sp-batch-entry"
          disabled={!ready || pending}
          onClick={() => {
            setError('');
            setPreview(null);
            setMode('order');
          }}
        >
          {t('批量下單', 'Batch orders')}
        </button>
      )}
      {(pending || result || (count > 0 && error)) && (
        <button className="sp-batch-summary" onClick={() => setMode('result')}>
          {cancelOnly ? t('撤單批次結果', 'Cancellation results') : t('批次結果', 'Batch results')}{' '}
          · {count} ·{' '}
          {pending
            ? labels[progress]
            : results.length
              ? `${results.filter((r) => r.phase === 'rejected').length} ${t('拒絕', 'rejected')} / ${results.filter((r) => r.phase === 'unknown').length} ${t('待核對', 'unverified')}`
              : t('查看詳情', 'View details')}
        </button>
      )}
      <Dialog.Root
        open={mode !== null}
        onOpenChange={(open) => {
          if (!open) {
            if (mode === 'order') review.current?.abort();
            setMode(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="sp-dialog-overlay" />
          <Dialog.Content
            className="sp-dialog sp-batch-dialog"
            data-sp-theme="deep-sea-blue"
            data-testid="batch-dialog"
            onPointerDownOutside={(e) => e.preventDefault()}
            onOpenAutoFocus={(e) => {
              if (mode === 'result') e.preventDefault();
            }}
          >
            <Dialog.Title>
              {coin.replace('xyz:', '')} ·{' '}
              {mode === 'cancel'
                ? t('批量撤單', 'Batch cancellation')
                : mode === 'result'
                  ? t('批次結果', 'Batch results')
                  : t('批量限價單', 'Batch limit orders')}
            </Dialog.Title>
            <Dialog.Description>
              {mode === 'result'
                ? t(
                    '可以關閉此視窗繼續操作；狀態也會更新至委託與歷史訂單。',
                    'You can close this dialog and continue. Results also appear in open orders and history.',
                  )
                : t(
                    '僅限測試網。逐筆執行，可能部分成功；未知結果會自動核對，不會重發。',
                    'Testnet only. Items may succeed independently; uncertain outcomes are reconciled without resending.',
                  )}
            </Dialog.Description>
            <Dialog.Close
              className="sp-dialog-close"
              aria-label={t('關閉批量視窗', 'Close batch dialog')}
            >
              <Cross2Icon />
            </Dialog.Close>
            {mode === 'order' && (
              <>
                <p className="muted">
                  {t(
                    EXECUTION_PROFILE.network === 'mainnet'
                      ? '2–5 筆開倉單 · 每筆至少 10 USD · 整批至多 100 USD · GTC'
                      : '2–100 筆開倉單 · 每筆 10–100 USD · GTC',
                    EXECUTION_PROFILE.network === 'mainnet'
                      ? '2–5 opening orders · At least 10 USD each · Up to 100 USD total · GTC'
                      : '2–100 opening orders · 10–100 USD each · GTC',
                  )}
                </p>
                <fieldset disabled={pending} className="sp-batch-fields">
                  <details>
                    <summary>{t('貼上多筆訂單', 'Paste orders')}</summary>
                    <label>
                      {t('每行：方向,限價,數量', 'Each line: side,limit,size')}
                      <textarea
                        aria-label="Batch paste"
                        value={paste}
                        onChange={(e) => setPaste(e.target.value)}
                        placeholder={'buy,58000,0.0002\nsell,62000,0.0002'}
                      />
                    </label>
                    <button onClick={importRows}>{t('套用訂單', 'Apply rows')}</button>
                  </details>
                  <div className="sp-batch-rows">
                    {rows.map((row, index) => (
                      <div className="sp-batch-row" key={index}>
                        <span>{index + 1}</span>
                        <label>
                          <span className="sp-visually-hidden">
                            {t('方向', 'Side')} {index + 1}
                          </span>
                          <select
                            aria-label={`Batch side ${index + 1}`}
                            value={row.side}
                            onChange={(e) =>
                              edit(index, { side: e.target.value as 'buy' | 'sell' })
                            }
                          >
                            <option value="buy">{t('買入', 'Buy')}</option>
                            <option value="sell">{t('賣出', 'Sell')}</option>
                          </select>
                        </label>
                        <label>
                          {t('限價', 'Limit')}
                          <input
                            type="text"
                            aria-label={`Batch price ${index + 1}`}
                            inputMode="decimal"
                            value={row.price}
                            onChange={(e) => edit(index, { price: e.target.value })}
                          />
                        </label>
                        <label>
                          {t('數量', 'Size')}
                          <input
                            type="text"
                            aria-label={`Batch size ${index + 1}`}
                            inputMode="decimal"
                            value={row.quantity}
                            onChange={(e) => edit(index, { quantity: e.target.value })}
                          />
                        </label>
                        <button
                          aria-label={`${t('移除第', 'Remove row')} ${index + 1}`}
                          disabled={rows.length <= 2}
                          onClick={() => {
                            setRows((old) => old.filter((_, n) => n !== index));
                            setPreview(null);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <button
                    disabled={rows.length >= EXECUTION_PROFILE.maxBatchOrders}
                    onClick={() => {
                      setRows((old) => [...old, { ...old[old.length - 1]! }]);
                      setPreview(null);
                    }}
                  >
                    {t('新增一筆', 'Add order')}
                  </button>
                </fieldset>
                {preview && (
                  <div className="sp-batch-totals" data-testid="batch-review">
                    <span>
                      {preview.rows.length} {t('筆', 'orders')}
                    </span>
                    <span>
                      {t('名義金額', 'Notional')} {preview.notional} USD
                    </span>
                    <span>
                      {t('含費用預留', 'Reserve including fees')} {preview.fundsRequired} USDC
                    </span>
                  </div>
                )}
                {preview ? (
                  <button
                    className="sp-primary"
                    disabled={pending || !ready}
                    onClick={() => void send('order')}
                  >
                    {t('確認送出整批', 'Confirm batch')}
                  </button>
                ) : (
                  <button
                    className="sp-primary"
                    disabled={pending || !ready}
                    onClick={() => void check()}
                  >
                    {pending ? t('核對中…', 'Checking…') : t('預覽整批', 'Review batch')}
                  </button>
                )}
              </>
            )}
            {mode === 'cancel' && (
              <>
                <div className="sp-batch-rows">
                  {selected.map((o) => (
                    <p key={o.oid}>
                      #{o.oid} · {o.draft.side === 'buy' ? t('買入', 'Buy') : t('賣出', 'Sell')}{' '}
                      {o.draft.quantity} @ {o.draft.price}
                    </p>
                  ))}
                </div>
                <button
                  className="sp-primary"
                  disabled={!ready || pending || selected.length < 2 || selected.length > 100}
                  onClick={() => void send('cancel')}
                >
                  {t('確認撤銷已選', 'Confirm selected cancellations')} ({selected.length})
                </button>
              </>
            )}
            {mode === 'result' && (
              <>
                {pending && (
                  <p role="status">
                    {labels[progress]} · {count} {t('筆', 'items')}
                  </p>
                )}
                {pending && queueId && ['queued', 'checking', 'throttled'].includes(progress) && (
                  <button onClick={() => void service.queue.remove(queueId)}>
                    {t('移出整批佇列', 'Remove queued batch')}
                  </button>
                )}
                <div className="sp-batch-rows">
                  {results.map((row, index) => (
                    <div
                      className="sp-batch-result"
                      data-testid="batch-result-row"
                      data-phase={row.phase}
                      key={'clientIntentId' in row ? row.clientIntentId : row.id}
                    >
                      <span>
                        {index + 1} · {row.oid === null ? '—' : `#${row.oid}`}
                      </span>
                      <strong>{labels[row.phase]}</strong>
                    </div>
                  ))}
                </div>
                {cancelOnly && !!results.length && (
                  <p className="muted">
                    {t(
                      '撤單回覆仍須確認最終狀態，期間原訂單可能成交。',
                      'Cancellation replies still require final-state verification; a fill may win the race.',
                    )}
                  </p>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="sp-batch-error">
                {error}
              </p>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
