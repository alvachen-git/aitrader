'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  blocksNewOrder,
  type ExecutionScope,
  type IntentSeed,
  type PendingIntent,
} from '@stockperp/execution-domain';
import { BrowserIntentJournal, RecoverySession } from '@stockperp/execution-client';
import { simulationSource } from './simulation';

const labels: Record<PendingIntent['phase'], string> = {
  prepared: '本地已保存 · 尚未發送',
  unknown: '結果未知 · 只查詢，不重發',
  open: '已掛單（模擬）',
  partially_filled: '部分成交（模擬）',
  filled: '全部成交（模擬）',
  canceled: '已取消（模擬）',
  rejected: '已拒絕（模擬）',
  abandoned: '本地未發送意圖已放棄',
};
export default function RecoveryLab() {
  const journal = useMemo(() => new BrowserIntentJournal('simulation'), []);
  const [account, setAccount] = useState('a'),
    [records, setRecords] = useState<PendingIntent[]>([]),
    [nonce, setNonce] = useState(0),
    [scenario, setScenario] = useState('absent'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false);
  const scope = useMemo<ExecutionScope>(
    () => ({
      network: 'testnet',
      account: '0x' + (account === 'a' ? '1' : '2').repeat(40),
      signer: '0x' + (account === 'a' ? '1' : '2').repeat(40),
    }),
    [account],
  );
  const session = useRef<RecoverySession | null>(null),
    epoch = useRef(0);
  const reload = useCallback(async () => {
    const current = epoch.current;
    const state = await journal.read(scope);
    if (current === epoch.current) {
      setRecords(state.intents);
      setNonce(state.lastNonce);
      setLoaded(true);
    }
  }, [journal, scope]);
  useEffect(() => {
    let active = true;
    epoch.current++;
    void reload().catch(() => {
      if (active) setError('無法讀取本地儲存；新增意圖已停用。');
    });
    return () => {
      active = false;
      epoch.current++;
      session.current?.close();
    };
  }, [reload]);
  async function run(task: () => Promise<unknown>) {
    const current = epoch.current;
    setBusy(true);
    setError('');
    try {
      await task();
      if (current === epoch.current) await reload();
    } catch (e) {
      if (current === epoch.current) setError(e instanceof Error ? e.message : '操作未完成');
    } finally {
      if (current === epoch.current) setBusy(false);
    }
  }
  function create() {
    const seed: IntentSeed = {
      scope,
      walletId: 'synthetic-lab-only',
      reference: {
        key: { network: 'testnet', dex: '', coin: 'BTC' },
        assetId: 3,
        revision: 'a'.repeat(64),
      },
      draft: { side: 'buy', price: '60000', quantity: '1', reduceOnly: false, tif: 'Gtc' },
    };
    void run(() => journal.prepare(seed));
  }
  function recover(intent: PendingIntent) {
    session.current?.close();
    const next = new RecoverySession(journal, scope, simulationSource(intent, scenario));
    session.current = next;
    void run(() => next.recover(intent.clientIntentId));
  }
  function changeAccount(value: string) {
    epoch.current++;
    session.current?.close();
    setRecords([]);
    setNonce(0);
    setLoaded(false);
    setBusy(false);
    setError('');
    setAccount(value);
  }
  const pending = records.filter(blocksNewOrder).length;
  return (
    <main>
      <header>
        <strong>StockPerp.</strong>
        <span className="badge">Testnet · 本地演練</span>
      </header>
      <section>
        <p className="eyebrow">S2-03 / 恢復驗證</p>
        <h1>未知結果，保留再核對。</h1>
        <p>
          此頁只使用合成帳戶和模擬回應，不連接錢包、不查詢個人帳戶、不發送訂單。資料保存在獨立的演練資料庫。
        </p>
        <Link href="/market-check">返回公開行情與草稿</Link>
      </section>
      <section>
        <div className="toolbar">
          <label>
            演練帳戶{' '}
            <select
              aria-label="演練帳戶"
              value={account}
              onChange={(e) => changeAccount(e.target.value)}
            >
              <option value="a">合成帳戶 A</option>
              <option value="b">合成帳戶 B</option>
            </select>
          </label>
          <button disabled={busy} onClick={() => void run(reload)}>
            重新讀取本地記錄
          </button>
        </div>
        <p>
          nonce 高水位：<strong data-testid="nonce-high-water">{nonce}</strong> · 待處理意圖：
          <strong data-testid="pending-count">{pending}</strong>
        </p>
        <p>
          先保存意圖與
          nonce，再記錄可能已發送。存在本地待處理或未知意圖時，禁止新增訂單；刷新、切帳戶和查無訂單都不會自動重發或刪除記錄。
        </p>
        <button onClick={create} disabled={busy || !loaded || pending > 0}>
          建立本地演練意圖
        </button>
        <label className="simulation-scenario">
          恢復情境{' '}
          <select
            aria-label="恢復情境"
            value={scenario}
            onChange={(e) => setScenario(e.target.value)}
          >
            <option value="absent">查無訂單（unknownOid）</option>
            <option value="open">已掛單</option>
            <option value="partial">部分成交 + 重複成交資料</option>
            <option value="filled">全部成交</option>
            <option value="canceled">部分成交後取消</option>
            <option value="failure">查詢逾時</option>
            <option value="conflict">狀態與委託來源衝突</option>
          </select>
        </label>
        {error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}
      </section>
      <section aria-label="意圖記錄">
        <h2>本地意圖記錄</h2>
        {loaded && !records.length && <p>尚無記錄。</p>}
        {records
          .slice()
          .reverse()
          .map((i) => (
            <article className="intent-card" key={i.clientIntentId} data-testid="intent-card">
              <h3 data-testid="intent-phase" data-phase={i.phase}>
                {labels[i.phase]}
              </h3>
              <dl>
                <dt>意圖 ID</dt>
                <dd data-testid="intent-id">{i.clientIntentId}</dd>
                <dt>cloid</dt>
                <dd>{i.cloid}</dd>
                <dt>nonce</dt>
                <dd data-testid="intent-nonce">{i.nonce}</dd>
                <dt>已確認成交量 / 原數量</dt>
                <dd data-testid="filled-size">
                  {i.filledSize} / {i.seed.draft.quantity}
                </dd>
                <dt>去重後成交筆數</dt>
                <dd data-testid="fill-count">{i.fills.length}</dd>
                <dt>核對結果</dt>
                <dd>{i.reason}</dd>
              </dl>
              <div className="toolbar">
                {i.phase === 'prepared' ? (
                  <>
                    <button
                      disabled={busy}
                      onClick={() => void run(() => journal.markDispatch(scope, i.clientIntentId))}
                    >
                      模擬已發送但結果未知
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => void run(() => journal.abandon(scope, i.clientIntentId))}
                    >
                      放棄未發送意圖
                    </button>
                  </>
                ) : i.dispatchStartedAtMs !== null ? (
                  <button disabled={busy} onClick={() => recover(i)}>
                    執行模擬恢復查詢
                  </button>
                ) : null}
              </div>
            </article>
          ))}
      </section>
      <footer>演練紀錄不代表交易所訂單。實際錢包簽名與交易執行仍待後續工作包接入。</footer>
    </main>
  );
}
