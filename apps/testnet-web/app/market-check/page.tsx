'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { TestnetPublicReader, type TestnetRegistry } from '@stockperp/execution-client';
import { DraftEditor } from '../draft-editor';

type BookSnapshot = Awaited<ReturnType<TestnetPublicReader['readBook']>>;
export default function Page() {
  const [reader] = useState(() => new TestnetPublicReader());
  const [registry, setRegistry] = useState<TestnetRegistry | null>(null);
  const [selected, setSelected] = useState('BTC');
  const [metadataGeneration, setMetadataGeneration] = useState(0);
  const [bookGeneration, setBookGeneration] = useState(0);
  const [snapshot, setSnapshot] = useState<BookSnapshot | null>(null);
  const [metadataError, setMetadataError] = useState(false);
  const [bookError, setBookError] = useState(false);
  const [loadingMetadata, setLoadingMetadata] = useState(true);
  const [loadingBook, setLoadingBook] = useState(false);
  const [now, setNow] = useState(0);
  const market = registry?.markets.find((item) => item.reference.key.coin === selected);

  useEffect(() => {
    const controller = new AbortController();
    reader
      .loadRegistry(controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setRegistry(value);
        setLoadingMetadata(false);
        setLoadingBook(value.markets.length > 0);
        setSelected((coin) =>
          value.markets.some((item) => item.reference.key.coin === coin)
            ? coin
            : (value.markets[0]?.reference.key.coin ?? 'BTC'),
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setMetadataError(true);
          setLoadingMetadata(false);
        }
      });
    return () => controller.abort();
  }, [reader, metadataGeneration]);

  useEffect(() => {
    if (!registry || !market) return;
    const controller = new AbortController();
    reader
      .readBook(registry, market.reference, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          setSnapshot(value);
          setNow(Date.now());
          setLoadingBook(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setBookError(true);
          setLoadingBook(false);
        }
      });
    return () => controller.abort();
  }, [reader, registry, market, bookGeneration]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  function resetBook() {
    setSnapshot(null);
    setBookError(false);
    setLoadingBook(true);
  }
  const book = snapshot?.book;
  const stale =
    snapshot && (now - snapshot.receivedAtMs > 30_000 || (book && now - book.time > 30_000));
  return (
    <main>
      <header>
        <strong className="brand">StockPerp.</strong>
        <span className="badge">Testnet · 只讀</span>
      </header>
      <section className="intro">
        <p className="eyebrow">S2 / 測試網環境核對</p>
        <h1>交易測試，從資料開始。</h1>
        <p>獨立測試網的公開市場與委託簿快照。簽名、下單、撤單和減倉將在後續工作包開放。</p>
        <p className="muted">資料來源：api.hyperliquid-testnet.xyz · 本頁不連接錢包</p>
      </section>
      <div className="toolbar">
        <label>
          測試市場
          <select
            aria-label="測試市場"
            value={selected}
            disabled={!registry || loadingMetadata}
            onChange={(event) => {
              resetBook();
              setSelected(event.target.value);
            }}
          >
            {(registry?.markets ?? []).map((item) => (
              <option key={item.reference.key.coin} value={item.reference.key.coin}>
                {item.reference.key.coin}
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={loadingMetadata || (Boolean(market) && loadingBook)}
          onClick={() => {
            setRegistry(null);
            resetBook();
            setMetadataError(false);
            setLoadingMetadata(true);
            setMetadataGeneration((value) => value + 1);
          }}
        >
          重新核對市場
        </button>
      </div>
      {loadingMetadata && <p role="status">正在核對測試網元資料…</p>}
      {metadataError && <p role="alert">測試網元資料暫時無法核對。請重新核對市場。</p>}
      {registry && !market && <p role="status">測試網沒有可核對的候選市場。</p>}
      {market && (
        <>
          <section className="market">
            <div className="section-heading">
              <h2>{selected}</h2>
              <span>{market.reference.key.dex || '原生 DEX'}</span>
            </div>
            <dl className="metrics">
              <div>
                <dt>測試網資產 ID</dt>
                <dd data-testid="asset-id">{market.reference.assetId}</dd>
              </div>
              <div>
                <dt>數量小數位</dt>
                <dd>{market.szDecimals}</dd>
              </div>
              <div>
                <dt>最高槓桿</dt>
                <dd>{market.maxLeverage}×</dd>
              </div>
              <div>
                <dt>抵押幣</dt>
                <dd>{market.collateral.name}</dd>
              </div>
            </dl>
            <p>
              保證金模式：<strong>{market.marginMode}</strong> · 僅逐倉：
              {market.onlyIsolated ? '是' : '否'} · 已下架：{market.isDelisted ? '是' : '否'}
            </p>
            {(market.onlyIsolated || market.marginMode === 'noCross') && (
              <p className="notice">
                此市場限制逐倉；後續交易須另外核對帳戶模式與保證金。本頁不調整模式。
              </p>
            )}
            <details>
              <summary>市場核對資訊</summary>
              <p>最早接收時間：{new Date(registry!.receivedAtMs).toLocaleTimeString('zh-TW')}</p>
              <p className="revision">版本：{registry!.revision}</p>
              <p>資產 ID 由本次測試網 DEX 槽位與元資料位置計算。</p>
            </details>
          </section>
          <section>
            <div className="section-heading">
              <h2>委託簿快照</h2>
              <button
                disabled={loadingBook || loadingMetadata}
                onClick={() => {
                  resetBook();
                  setBookGeneration((value) => value + 1);
                }}
              >
                更新快照
              </button>
            </div>
            <p className="muted">手動更新；30 秒後標示陳舊。單邊或空盤不補造價格。</p>
            {loadingBook && <p role="status">讀取委託簿…</p>}
            {bookError && <p role="alert">委託簿無法核對，請更新快照重試。</p>}
            {snapshot && (
              <>
                <p data-testid="book-status">
                  {stale ? '陳舊快照' : '已取得快照'} · 接收{' '}
                  {new Date(snapshot.receivedAtMs).toLocaleTimeString('zh-TW')} · 來源{' '}
                  {book ? new Date(book.time).toLocaleTimeString('zh-TW') : '未提供'}
                </p>
                {!book || book.levels.every((side) => side.length === 0) ? (
                  <p>空委託簿</p>
                ) : (
                  <>
                    {book.levels.some((side) => side.length === 0) && (
                      <p className="notice">單邊委託簿</p>
                    )}
                    <div className="books">
                      {book.levels.map((side, index) => (
                        <div key={index}>
                          <h3>{index === 0 ? '買盤' : '賣盤'}</h3>
                          <table>
                            <thead>
                              <tr>
                                <th>價格</th>
                                <th>數量</th>
                              </tr>
                            </thead>
                            <tbody>
                              {side.slice(0, 5).map((level) => (
                                <tr key={level.px}>
                                  <td>{level.px}</td>
                                  <td>{level.sz}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          {side.length === 0 && <p>暫無報價</p>}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        </>
      )}
      {market && registry && (
        <DraftEditor
          market={market}
          metadataReceivedAtMs={registry.receivedAtMs}
          snapshot={snapshot}
          generation={metadataGeneration + bookGeneration}
          now={now}
        />
      )}
      <footer>
        <p>
          <Link href="/trade" prefetch={false}>
            開啟測試網交易
          </Link>
        </p>
        <p>
          <Link href="/wallet-check" prefetch={false}>
            錢包簽名檢查（不下單）
          </Link>
        </p>
        測試網市場存在或有報價，不代表已完成交易驗證。原有主網只讀入口仍獨立運行於 3000 端口。
        <p>
          <Link href="/recovery-lab" prefetch={false}>
            開啟本地恢復演練（合成資料）
          </Link>
        </p>
      </footer>
    </main>
  );
}
