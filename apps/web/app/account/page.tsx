'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AccountSession,
  WalletController,
  BinanceQrProvider,
  BINANCE_QR_ID,
  S1ReadScheduler,
  type AccountSourceKey,
  type QuoteCoin,
} from '@stockperp/hyperliquid-adapter';

type View = ReturnType<AccountSession['getSnapshot']>;
type Wallet = ReturnType<WalletController['getSnapshot']>;
const text = (value: string | number | boolean | null | undefined) =>
  value === null || value === undefined ? '—' : String(value);
const healthLabel: Record<string, string> = {
  live: '已同步',
  partial: '部分資料無效',
  syncing: '正在核對',
  loading: '載入中',
  stale: '資料陳舊',
  unavailable: '來源失敗',
};
const walletErrors: Record<string, string> = {
  CONNECTION_CANCELLED: '已取消掃碼，可重新連接。',
  WALLET_TIMEOUT: '連接等待逾時，已清除此次會話。請重新連接。',
  CONNECTION_REJECTED: '你已拒絕連接，可重新選擇錢包。',
  WALLET_REQUEST_PENDING: '錢包已有待處理請求，請查看擴充功能。',
  WALLET_UNAVAILABLE: '錢包無法回應，請解鎖後重試。',
  INVALID_WALLET_ACCOUNTS: '錢包返回了無效地址。',
  WALLET_NOT_FOUND: '找不到所選錢包。',
};

function SourceInfo({ view, name }: { view: View; name: AccountSourceKey }) {
  const source = view.sources[name];
  return (
    <p className="source-info" data-testid={'source-' + name}>
      {healthLabel[source.health] ?? source.health} · {source.origin?.toUpperCase() ?? '—'} · 接收{' '}
      {source.receivedAtMs === null ? '—' : new Date(source.receivedAtMs).toLocaleTimeString()} ·
      源時間{' '}
      {source.sourceEventAtMs === null
        ? '未提供'
        : new Date(source.sourceEventAtMs).toLocaleTimeString()}
      {source.error ? ' · ' + source.error : ''}
    </p>
  );
}
export default function AccountDiagnostics() {
  const controls = useRef<{
    wallet: WalletController;
    account: AccountSession;
    scheduler: S1ReadScheduler;
  } | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [provider, setProvider] = useState('');
  const [coin, setCoin] = useState<QuoteCoin>('xyz:NVDA');
  useEffect(() => {
    const controller = new WalletController();
    const scheduler = new S1ReadScheduler();
    const account = new AccountSession({ reader: scheduler.account });
    controls.current = { wallet: controller, account, scheduler };
    let priorChain: string | null = null;
    const updateWallet = () => {
      const next = controller.getSnapshot();
      account.setAccount(next.status === 'connected' ? next.address : null);
      if (next.address && priorChain !== null && priorChain !== next.chainId) account.refresh();
      priorChain = next.chainId;
      setWallet(next);
    };
    const stopWallet = controller.subscribe(updateWallet);
    const stopAccount = account.subscribe(() => setView(account.getSnapshot()));
    const injected = window as Window & { ethereum?: unknown; binancew3w?: { ethereum?: unknown } };
    controller.start(window, injected.ethereum, injected.binancew3w?.ethereum);
    const binanceQr = new BinanceQrProvider();
    controller.addRemoteWallet(
      { id: BINANCE_QR_ID, name: 'Binance Wallet（App 掃碼）', rdns: 'com.binance.wallet' },
      binanceQr,
      () => binanceQr.endSession(),
    );
    updateWallet();
    setView(account.getSnapshot());
    const visibility = () => {
      if (document.hidden) account.setVisible(false);
      else void controller.recheck().then(() => account.setVisible(true));
    };
    if (document.hidden) account.setVisible(false);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      stopWallet();
      stopAccount();
      document.removeEventListener('visibilitychange', visibility);
      controller.dispose();
      account.dispose();
      scheduler.dispose();
      controls.current = null;
    };
  }, []);
  return (
    <main className="account-page">
      <header>
        <Link href="/" className="brand">
          StockPerp<span className="brand-dot">.</span>
        </Link>
        <span className="badge">Mainnet · Read only</span>
      </header>
      <section className="account-intro">
        <p className="eyebrow">S1-04 / ACCOUNT DIAGNOSTICS</p>
        <h1>錢包與帳戶只讀核對</h1>
        <p className="lead">
          連接目前主帳戶，查看原生 DEX 與 XYZ
          的持倉和委託。這不是全帳戶資產總覽；本版本不提供倉位操作。
        </p>
      </section>
      <section className="account-panel" aria-label="Wallet connection">
        <div className="account-controls">
          <label>
            錢包提供方
            <select
              aria-label="錢包提供方"
              value={provider}
              onChange={(event) => {
                controls.current?.wallet.disconnect();
                setProvider(event.target.value);
              }}
            >
              <option value="">請選擇錢包</option>
              {wallet?.choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.name}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={!provider || wallet?.status === 'connecting'}
            onClick={() => {
              void controls.current?.wallet.connect(provider);
            }}
          >
            連接錢包（只讀）
          </button>
          <button
            disabled={!wallet?.address && wallet?.status !== 'connecting'}
            onClick={() => controls.current?.wallet.disconnect()}
          >
            斷開本站連接
          </button>
        </div>
        {!wallet?.choices.some((choice) => choice.discovery !== 'remote') && (
          <p>
            未偵測到擴充錢包。可選擇 Binance Wallet（App 掃碼），或使用已安裝 Binance
            Wallet、MetaMask、Rabby 的瀏覽器。
          </p>
        )}
        <p className="source-info">
          不請求簽名。App 掃碼請使用幣安錢包中的掃一掃；等待上限為 3
          分鐘。斷開會清除本站資料及掃碼會話；擴充錢包的網站授權需在錢包內管理。請選擇實際主帳戶，勿使用
          API agent 地址。
        </p>
        {wallet?.error && <p role="alert">{walletErrors[wallet.error] ?? '連接失敗，請重試。'}</p>}
        <p>錢包狀態：{wallet?.status ?? 'disconnected'}</p>
        {wallet?.address && (
          <p className="account-address" data-testid="connected-address">
            {wallet.address}
          </p>
        )}
        {wallet?.address && (
          <p className="source-info">
            錢包 chainId：{wallet.chainId ?? '—'}；資料網路固定 Hyperliquid
            主網，不自動切換錢包網路。
          </p>
        )}
      </section>
      {view?.address && (
        <>
          <section className="account-panel">
            <div className="account-controls">
              <label>
                當前合約
                <select
                  aria-label="當前合約"
                  value={coin}
                  onChange={(event) => {
                    const next = event.target.value as QuoteCoin;
                    setCoin(next);
                    controls.current?.account.select(next);
                  }}
                >
                  <option>xyz:NVDA</option>
                  <option>xyz:TSLA</option>
                  <option>xyz:AMD</option>
                </select>
              </label>
              <button
                onClick={() => {
                  void controls.current?.wallet
                    .recheck()
                    .then(() => controls.current?.account.refresh());
                }}
              >
                重新核對帳戶
              </button>
            </div>
            <p data-testid="account-connection">
              同步狀態：{view.connection} · 訂閱 {view.activeSubscriptions} / 確認{' '}
              {view.acknowledgedSubscriptions}
            </p>
            <p data-testid="account-mode">
              原始模式：{text(view.sources.mode.data?.raw)} · 有效分類：{view.effectiveMode}
            </p>
            <SourceInfo view={view} name="mode" />
            <p data-testid="balance-source">餘額來源：{view.balanceSource}</p>
            {!view.modeSupported && (
              <p role="status">
                模式待確認或僅提供有限支援；保留原始餘額與持倉，不提供完整風險計算。
              </p>
            )}
            <p className="source-info">
              各來源並非原子快照，接收時間差 {text(view.sourceSkewMs)} ms。每 30 秒重新核對；超過 60
              秒未更新顯示陳舊。帳戶資料只保存在本頁記憶體。
            </p>
            {view.error && <p role="alert">{view.error}</p>}
          </section>
          <section className="account-panel">
            <h2>Spot 餘額與占用</h2>
            <SourceInfo view={view} name="spot" />
            {view.effectiveMode === 'standard' && (
              <p>Standard 現貨餘額，與下列逐 DEX 永續餘額分開。</p>
            )}
            {view.sources.spot.data && (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Token / Coin</th>
                      <th>Total</th>
                      <th>Hold</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.sources.spot.data.balances.map((row, i) => (
                      <tr key={i}>
                        {row.value ? (
                          <>
                            <td>
                              {text(row.value.token)} / {row.value.coin}
                            </td>
                            <td>{row.value.total}</td>
                            <td>{row.value.hold}</td>
                          </>
                        ) : (
                          <td colSpan={3}>無法解讀的餘額項目 {row.coin ?? ''}，請核對來源。</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!view.sources.spot.data.balances.length && <p>本次來源返回空餘額清單。</p>}
              </div>
            )}
          </section>
          {(['native', 'xyz'] as const).map((dex) => {
            const source = view.sources[dex];
            const ordersKey = dex === 'xyz' ? 'xyzOrders' : 'nativeOrders';
            const orders = view.sources[ordersKey];
            return (
              <section className="account-panel" key={dex} data-testid={'dex-' + dex}>
                <h2>{dex === 'xyz' ? 'XYZ' : '原生 DEX（委託亦可能含現貨）'}</h2>
                <SourceInfo view={view} name={dex} />
                {view.effectiveMode === 'standard' && (
                  <p data-testid={'standard-balance-' + dex}>
                    Account value：{text(source.data?.marginSummary?.accountValue)} · Withdrawable：
                    {text(source.data?.withdrawable)}（可提取額，不等於可開倉保證金）
                  </p>
                )}
                {source.data?.issues.length ? (
                  <p role="alert">部分帳戶欄位無效，未轉換為零。</p>
                ) : null}
                <h3>持倉</h3>
                {source.data && (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Coin</th>
                          <th>Size</th>
                          <th>Entry</th>
                          <th>未實現 PnL</th>
                          <th>Margin used</th>
                          <th>Liquidation</th>
                          <th>Leverage</th>
                        </tr>
                      </thead>
                      <tbody>
                        {source.data.positions.map((row, i) => (
                          <tr key={i}>
                            {row.value ? (
                              <>
                                <td>{row.value.coin}</td>
                                <td>{row.value.szi}</td>
                                <td>{text(row.value.entryPx)}</td>
                                <td>{text(row.value.unrealizedPnl)}</td>
                                <td>{text(row.value.marginUsed)}</td>
                                <td>{text(row.value.liquidationPx)}</td>
                                <td>
                                  {row.value.leverage
                                    ? row.value.leverage.type + ' ' + row.value.leverage.value + '×'
                                    : '—'}
                                </td>
                              </>
                            ) : (
                              <td colSpan={7}>
                                未能解讀的持倉 {row.coin ?? ''}；這不表示沒有持倉。
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!source.data.positions.length && <p>本次來源返回空持倉清單。</p>}
                  </div>
                )}
                <h3>未成交委託</h3>
                <SourceInfo view={view} name={ordersKey} />
                {orders.data && (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Coin / OID</th>
                          <th>方向</th>
                          <th>Limit / Size</th>
                          <th>類型</th>
                          <th>Trigger</th>
                          <th>Reduce only</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orders.data.orders.map((row, i) => (
                          <tr key={i}>
                            {row.value ? (
                              <>
                                <td>
                                  {row.value.coin} / {row.value.oid}
                                </td>
                                <td>{row.value.side === 'B' ? 'Buy' : 'Sell'}</td>
                                <td>
                                  {row.value.limitPx} / {row.value.sz}
                                </td>
                                <td>{text(row.value.orderType)}</td>
                                <td>
                                  {text(row.value.triggerCondition)} / {text(row.value.triggerPx)} /{' '}
                                  {text(row.value.isTrigger)}
                                </td>
                                <td>{text(row.value.reduceOnly)}</td>
                              </>
                            ) : (
                              <td colSpan={6}>
                                未能解讀的委託 {row.coin ?? ''}；這不表示沒有委託。
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!orders.data.orders.length && <p>本次來源返回空委託清單。</p>}
                  </div>
                )}
              </section>
            );
          })}
          <section className="account-panel">
            <h2>當前合約原始額度 · {view.coin}</h2>
            <SourceInfo view={view} name="limits" />
            <p>兩元素陣列的方向語義尚未確認，不標為買賣額度，也不當作現金或可用保證金。</p>
            {view.sources.limits.data && (
              <dl>
                <dt>maxTradeSzs（原始順序）</dt>
                <dd>{view.sources.limits.data.maxTradeSzs.join(' / ')}</dd>
                <dt>availableToTrade（原始順序）</dt>
                <dd>{view.sources.limits.data.availableToTrade.join(' / ')}</dd>
                <dt>Leverage</dt>
                <dd>
                  {view.sources.limits.data.leverage.type} {view.sources.limits.data.leverage.value}
                  ×
                </dd>
              </dl>
            )}
          </section>
        </>
      )}
      <footer>
        僅覆蓋目前地址的原生 DEX 與 XYZ。無跨 DEX 權益加總、無下單/撤單/平倉功能。正式交易頁在 S1-05
        接入。
      </footer>
    </main>
  );
}
