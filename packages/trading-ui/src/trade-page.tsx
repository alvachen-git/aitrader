'use client';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { translate, isMainnet, isPreviewBuild, networkText } from './copy';
import { writeAccessIssue } from '@stockperp/execution-domain';
import Link from 'next/link';
import { downloadDiagnostics } from './terminal/diagnostics';
import * as Dialog from '@radix-ui/react-dialog';
import {
  BarChartIcon,
  ArrowRightIcon,
  PersonIcon,
  Cross2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
} from '@radix-ui/react-icons';
import { BatchTicket, type BatchLifecycle } from './terminal/batch-ticket';
import { DepthPanel } from './terminal/depth-panel';
import { PositionPanel } from './terminal/position-panel';
import { MarketChart } from './terminal/chart';
import { MarketSelector } from './terminal/market-selector';
import { WalletPanel } from './terminal/wallet-panel';
import { LocalArchive } from './terminal/local-archive';
import { OrderHistory } from './terminal/order-history';
import { TradeHistory } from './terminal/trade-history';
import { useMarket } from './terminal/use-market';
import {
  visibleOrders,
  applyOrderReports,
  reconcileFeedback,
  inFlight,
  terminal,
  type FeedbackOperation,
  type FeedbackPhase,
  type VisibleOrder,
} from './terminal/operation-feedback';
import { TradeSound } from './terminal/sound';
import { afterPaint, recordTiming, yieldFeedback } from './terminal/timing';
import {
  DISPLAY_COINS,
  mergeOrderUpdates,
  reservedFunds,
  spendableFunds,
  type ExecutionWork,
  type OrderUpdate,
  type DisplayCoin,
  type CandleInterval,
} from '@stockperp/execution-client';
import '../../../docs/design/deep-sea-blue.tokens.css';
import './terminal.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ExecutionTrading,
  RateLimitWaitError,
  type TradingPreview,
  type ExecutionLiveState,
  type OperationProgress,
} from '@stockperp/execution-client';
import { WalletController } from '@stockperp/execution-client/wallet/controller';
import { BinanceQrProvider, BINANCE_QR_ID } from '@stockperp/execution-client/wallet/binance-qr';
import {
  addSignedExact,
  compareExact,
  multiplyExact,
  normalizeDecimalInput,
  type DraftInput,
} from '@stockperp/execution-domain';

type Dashboard = Awaited<ReturnType<ExecutionTrading['dashboard']>>;
type RecentFills = Awaited<ReturnType<ExecutionTrading['recentFills']>>;
const recordTabs = ['orders', 'positions', 'fills', 'history'] as const;
type RecordTab = (typeof recordTabs)[number];
function recordedFees(fills: Dashboard['journals'][number]['intents'][number]['fills']) {
  const totals = new Map<string, string>();
  for (const f of fills)
    totals.set(f.feeToken, addSignedExact(totals.get(f.feeToken) ?? '0', f.fee));
  return [...totals].map(([token, amount]) => amount + ' ' + token).join(' / ');
}
const errors: Record<string, [string, string]> = {
  MAINNET_PREVIEW_ONLY: ['主網預覽版尚未開放送出。', 'Mainnet preview: sending is not enabled.'],
  MAINNET_ACCOUNT_NOT_APPROVED: [
    '此帳戶未列入本版主網驗收範圍。',
    'This account is not approved for this mainnet build.',
  ],
  MARKET_NOT_APPROVED: [
    '此市場尚未開放主網新開倉。',
    'Mainnet opening is not enabled for this market.',
  ],
  BATCH_NOTIONAL_LIMIT: [
    '整批開倉名義額上限為 100 USD。',
    'Batch opening notional is limited to 100 USD.',
  ],
  BATCH_QUOTA_UNAVAILABLE: [
    '整批請求額度不足，未送出。請稍後更新帳戶或減少筆數。',
    'Insufficient request capacity for this batch. Not sent; refresh later or reduce the count.',
  ],
  BATCH_SIZE: [
    '請輸入 2–100 筆普通限價單，批量減倉尚未開放。',
    'Enter 2–100 opening limit orders. Batch reductions are not available.',
  ],

  RATE_LIMIT_WAIT: [
    '目前請求較多，這筆操作尚未送出。請稍後重新預覽。',
    'Requests are busy. This action was not sent; review it again shortly.',
  ],
  WALLET_CHECK_TIMEOUT: [
    '錢包暫時沒有回應，這筆操作尚未送出。請確認錢包後重新操作。',
    'The wallet did not respond. This action was not sent; check your wallet and try again.',
  ],
  FUNDS_RESERVED: [
    '可用資金已為其他待處理訂單預留。請減少數量或移除排隊訂單。',
    'Funds are reserved for pending orders. Reduce size or remove a queued order.',
  ],
  EXECUTION_QUEUE_FULL: [
    '待處理訂單已達上限，請等待或移除部分排隊訂單。',
    'Queue is full. Wait or remove queued orders.',
  ],
  RESERVATION_CAPACITY: [
    '待核對訂單較多，請先更新帳戶核對結果。',
    'Too many unverified orders. Reconcile the account first.',
  ],
  QUEUE_EXPIRED: [
    '排隊時間已超過價格核對期限，未送出。請重新預覽。',
    'Queued order expired without sending. Review it again.',
  ],
  QUEUE_REMOVED: ['已移出佇列，未送出。', 'Removed from queue; not sent.'],
  DUPLICATE_OPERATION: [
    '這筆操作已在處理，沒有重複送出。',
    'This action is already being processed; no duplicate was sent.',
  ],
  SESSION_REVOKED: [
    '會話已失效或被替換，請重新啟用。',
    'Session expired or was replaced. Enable a new session.',
  ],
  SESSION_UNAVAILABLE: ['請先啟用測試網交易會話。', 'Enable a testnet trading session first.'],
  AUTHORIZATION_UNKNOWN: [
    '授權結果尚未確認。請按「查詢會話授權」，不會重發授權。',
    'Authorization is unconfirmed. Check session authorization; it will not be resent.',
  ],
  SESSION_APPROVAL_REJECTED: [
    '交易所拒絕會話授權。請確認帳戶已在測試網啟用及有測試幣。',
    'Session authorization rejected. Check testnet account activation and test funds.',
  ],
  SIGNATURE_REJECTED: [
    '已取消錢包簽名，沒有提交訂單。',
    'Wallet signature rejected. No order submitted.',
  ],
  INSUFFICIENT_TEST_FUNDS: [
    '測試網可用資金不足。本頁按限價與標記價中較高者，預留整筆金額與費用。請先核對測試 USDC，再更新帳戶；主網餘額不能用於此頁。',
    'Insufficient test funds. This page reserves the full amount at the higher of limit and mark, plus fees. Check your test USDC, then refresh the account; mainnet funds cannot be used here.',
  ],
  BALANCE_UNVERIFIED: [
    '資金資料暫時無法核對，請更新帳戶；未知餘額不代表 0。',
    'Funds could not be verified. Refresh the account; an unknown balance is not zero.',
  ],
  TRIAL_RECHECK: [
    '前筆測試委託的終態仍在核對，請稍後再開倉。',
    'Waiting for the previous test order to be reconciled.',
  ],
  TRIAL_SCOPE: [
    '本次測試的帳戶、品種或訂單資料不符。',
    'Account, market or order does not match this test.',
  ],
  TRIAL_OPEN_ONLY: [
    '本輪僅限 BTC 開倉，無法減少既有持倉。',
    'This run allows only BTC orders that open exposure.',
  ],
  TRIAL_SINGLE_ONLY: ['本輪請逐筆確認開倉。', 'Confirm each opening order separately.'],
  TRIAL_NOTIONAL: ['每筆測試委託須為 10–15 USD。', 'Each test order must be 10–15 USD.'],
  TRIAL_REST_ONLY: ['請設定不跨價的限價。', 'Choose a non-crossing limit price.'],
  TRIAL_WINDOW: ['目前不在本輪開倉時間內。', 'The opening window is closed.'],
  TRIAL_PAUSED: [
    '有成交或結果待核對，已暫停新增委託。',
    'Opening paused while a fill or uncertain result is reviewed.',
  ],
  TRIAL_CAPACITY: [
    '本輪最多同時兩筆，合計 30 USD。',
    'At most two active orders and 30 USD in total.',
  ],
  TRIAL_FOREIGN_ORDER: [
    '只能撤銷本次測試建立的訂單。',
    'Only orders created in this run may be canceled.',
  ],
  ORDER_TEST_LIMIT: [
    '每單測試名義額上限為 100 USD。請減少數量。',
    'Test order notional is limited to 100 USD. Reduce the size.',
  ],
  MIN_NOTIONAL: [
    '普通限價單名義額至少 10 USD。',
    'Opening orders require at least 10 USD notional.',
  ],
  REDUCE_MIN_NOTIONAL_UNVERIFIED: [
    '本輪減倉也要求至少 10 USD；更小的零碎倉位暫請到官方測試網處理。',
    'This test also requires reductions of at least 10 USD. Manage smaller residuals on the official testnet.',
  ],
  UNRESOLVED_INTENT: [
    '有未確認訂單，請先查詢恢復。查不到不代表沒有送出，本站不會重發。',
    'An order is unresolved. Recover its status first. Missing results are not proof of non-submission.',
  ],
  ORDER_RESULT_UNKNOWN: [
    '訂單結果未知，請查詢恢復；不要重複下單。',
    'Order outcome is unknown. Recover its status; do not submit it again.',
  ],
  CANCEL_RESULT_UNKNOWN: [
    '撤單結果未知，請查詢恢復；原訂單仍可能成交。',
    'Cancel outcome is unknown. Recover status; the order may still fill.',
  ],
  CANCEL_UNRESOLVED: [
    '該訂單已有待確認撤單，請先查詢恢復。',
    'This order already has a pending cancellation. Recover status first.',
  ],
  OPENING_STATUS_UNVERIFIED: [
    '新開倉條件未能核對，請更新資料後再預覽。既有委託仍可撤單。',
    'Opening conditions could not be verified. Refresh and preview again. Existing orders can still be canceled.',
  ],
  XYZ_RULES_UNVERIFIED: [
    '無法核對 XYZ 市場規則或持倉上限，暫停新開倉；請稍後更新。',
    'XYZ market rules or open-interest limits are unavailable. Opening is paused; refresh later.',
  ],
  XYZ_RULES_STALE: ['XYZ 市場檢查已過期，請重新預覽。', 'XYZ checks expired. Preview again.'],
  XYZ_OPEN_INTEREST_CAP: [
    '此訂單可能超過市場或 XYZ 的持倉上限，暫停新開倉；可撤單或核對減倉。',
    'This order may exceed market or XYZ open-interest limits. Opening is paused; cancellation and reduction remain available.',
  ],
  XYZ_PRICE_DIVERGENCE: [
    '測試網標記價與預言機價格偏離超過 20%，暫停新開倉。這不是正式股票行情。',
    'Testnet mark and oracle differ by over 20%. Opening is paused. These are not live equity quotes.',
  ],
  FEE_RATE_UNVERIFIED: [
    '無法核對交易費用，請更新資料後再預覽。',
    'Trading fees could not be verified. Refresh and preview again.',
  ],
  MARKET_DELISTED: [
    '此市場已下架，不能提交訂單。',
    'This market is delisted. Orders are unavailable.',
  ],
  ISOLATED_ACCOUNT_REQUIRED: [
    '此市場只支援逐倉，請先在官方測試網確認並設定逐倉，再回來更新帳戶。本站不會代為切換。',
    'This market requires isolated margin. Review and configure it on the official testnet, then refresh here. This app does not change it.',
  ],
  BOOK_ONE_SIDED: [
    '目前只有單邊報價（缺少買盤或賣盤），本頁暫停新開倉預覽；可更新報價後再查看。',
    'Only one side of the order book is available. New-position previews are paused; refresh quotes to check again.',
  ],
  BOOK_EMPTY: [
    '目前沒有買賣報價，本頁暫停新開倉預覽；可更新報價後再查看。',
    'The order book is empty. New-position previews are paused; refresh quotes to check again.',
  ],
  BOOK_UNAVAILABLE: [
    '暫時無法取得報價，請更新後再預覽；既有委託仍可撤單。',
    'Quotes are temporarily unavailable. Refresh before previewing; existing orders can still be canceled.',
  ],
  ACCOUNT_MODE_UNVERIFIED: [
    '帳戶模式尚不支援。僅開放明確的 Standard / Unified。',
    'Account mode is unverified. Only explicit Standard / Unified modes are supported.',
  ],
  PREVIEW_EXPIRED: ['預覽已到期，請重新預覽。', 'Preview expired. Preview again.'],
  PREVIEW_CHANGED: [
    '持倉、保證金模式、槓桿或市場規則已改變，請重新預覽。',
    'Position, margin mode, leverage or market rules changed. Preview again.',
  ],
  PRICE_TOO_FAR_FROM_MARK: [
    '限價與標記價相差超過 20%，請核對。',
    'Limit price differs from mark by over 20%. Please review.',
  ],
  EXISTING_REDUCE_ORDER: [
    '此市場已有減倉委託，請先處理原委託。',
    'This market already has a reduce-only order. Manage it first.',
  ],
  REDUCE_EXCEEDS_POSITION: ['數量超過目前持倉。', 'Size exceeds the current position.'],
  REDUCE_WRONG_SIDE: ['減倉方向必須與持倉相反。', 'Reduction must oppose the position.'],
  NO_POSITION_TO_REDUCE: ['目前沒有可減持倉。', 'No position to reduce.'],
  PRICE_DECIMALS: ['價格小數位過多。', 'Too many price decimal places.'],
  PRICE_SIGNIFICANT_FIGURES: [
    '非整數價格最多 5 位有效數字。',
    'Non-integer prices allow at most 5 significant figures.',
  ],
  QUANTITY_DECIMALS: ['數量小數位過多。', 'Too many size decimal places.'],
  ORDER_NOT_OPEN: [
    '該委託已不在最新未成交清單中，請更新狀態。',
    'Order no longer appears in the latest open orders. Refresh its status.',
  ],
  OTHER_TAB_BUSY: [
    '另一分頁正在操作此帳戶，請稍後再試。',
    'Another tab is using this account. Try again shortly.',
  ],
};
const phases: Record<string, [string, string]> = {
  prepared: ['未送出', 'Not sent'],
  unknown: ['結果未知', 'Unknown'],
  open: ['掛單中', 'Open'],
  partially_filled: ['部分成交', 'Partially filled'],
  filled: ['已成交', 'Filled'],
  canceled: ['已取消', 'Canceled'],
  rejected: ['被拒絕', 'Rejected'],
  abandoned: ['未送出已作廢', 'Abandoned before send'],
};
export default function TradePage() {
  const [lang, setLang] = useState<'zh' | 'en'>('zh');
  const t = (zh: string, en: string) => translate(lang, zh, en);
  const control = useRef<WalletController | null>(null),
    service = useRef<ExecutionTrading | null>(null),
    busyRef = useRef(false);
  const [wallet, setWallet] = useState<ReturnType<WalletController['getSnapshot']> | null>(null);
  const [coin, setCoin] = useState<DisplayCoin>('BTC'),
    [busy, setBusy] = useState(false);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null),
    [preview, setPreview] = useState<TradingPreview | null>(null);
  const [live, setLive] = useState<ExecutionLiveState | null>(null),
    [liveEpoch, setLiveEpoch] = useState(0);
  const [operations, setOperations] = useState<FeedbackOperation[]>([]);
  const [writeBusy, setWriteBusy] = useState(false);
  const writeRef = useRef(new Set<string>());
  const cancelKeys = useRef(new Set<string>());
  const confirmedPreviews = useRef(new WeakSet<TradingPreview>());
  const [queueWork, setQueueWork] = useState<ExecutionWork[]>([]);
  const receipts = useRef(new Map<string, number>());
  const [reviewDraft, setReviewDraft] = useState<{ coin: DisplayCoin; draft: DraftInput } | null>(
    null,
  );
  const reviewRequest = useRef<AbortController | null>(null);
  const [reviewWait, setReviewWait] = useState<{ until: number; stopped: boolean } | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const sound = useRef<TradeSound | null>(null);
  useEffect(() => {
    const value = new TradeSound();
    sound.current = value;
    setSoundEnabled(value.loadPreference());
    return () => {
      value.close();
      sound.current = null;
    };
  }, []);
  const [accountOpen, setAccountOpen] = useState(false);
  const [recordTab, setRecordTab] = useState<RecordTab>('orders');
  const [recordsCollapsed, setRecordsCollapsed] = useState(false);
  const [depthOpen, setDepthOpen] = useState(false);
  const [wideDepth, setWideDepth] = useState(true);
  const depthButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1280px)');
    const update = () => setWideDepth(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const [orderReports, setOrderReports] = useState<OrderUpdate[]>([]);
  const [batchMode, setBatchMode] = useState<'order' | 'cancel' | 'result' | null>(null);
  const [batchCancelMode, setBatchCancelMode] = useState<'order' | 'cancel' | 'result' | null>(
    null,
  );
  const [selectedOids, setSelectedOids] = useState<number[]>([]);
  const [historyStatus, setHistoryStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  );
  const [historyAtLimit, setHistoryAtLimit] = useState(false);
  const historyRequest = useRef<ExecutionTrading | null>(null);
  const postWriteRefresh = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [fills, setFills] = useState<RecentFills | null>(null);
  const [fillsStatus, setFillsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const fillsEpoch = useRef(0),
    refreshEpoch = useRef(0);
  const dashboardRequest = useRef<{
    service: ExecutionTrading;
    coin: string;
    controller: AbortController;
    again: boolean;
  } | null>(null);
  const fillsRequest = useRef<{ service: ExecutionTrading; again: boolean } | null>(null);
  const [operation, setOperation] = useState<'review' | 'submit' | 'other'>('other');
  const [interval, setIntervalChoice] = useState<CandleInterval>('1h');
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const market = useMarket(coin, interval, watchlistOpen);
  useEffect(() => {
    if (market.chart.receivedAt !== null && !document.hidden) {
      afterPaint(
        'market.render',
        performance.now() - Math.max(0, Date.now() - market.chart.receivedAt),
      );
    }
  }, [market.chart.receivedAt]);
  const previewButton = useRef<HTMLButtonElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  const recordTabRef = useRef(recordTab);
  recordTabRef.current = recordTab;
  const coinRef = useRef(coin);
  coinRef.current = coin;
  const [session, setSession] = useState({
    ready: false,
    expiresAt: null as number | null,
    pending: false,
  });
  const [draft, setDraft] = useState<DraftInput>({
    side: 'buy',
    price: '',
    quantity: '',
    reduceOnly: false,
  });
  const [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [now, setNow] = useState(0);
  useEffect(() => {
    const c = new WalletController();
    control.current = c;
    const stop = c.subscribe(() => {
      setWallet(c.getSnapshot());
      if (service.current && !service.current.binding.isCurrent()) {
        service.current.close();
        service.current = null;
        setDashboard(null);
        setOperations([]);
        setOrderReports([]);
        setHistoryStatus('idle');
        setHistoryAtLimit(false);
        historyRequest.current = null;
        receipts.current.clear();
        writeRef.current.clear();
        cancelKeys.current.clear();
        setQueueWork([]);
        setWriteBusy(false);
        reviewRequest.current?.abort();
        setReviewDraft(null);
        fillsEpoch.current++;
        refreshEpoch.current++;
        setFills(null);
        setFillsStatus('idle');
        setLive(null);
        setPreview(null);
        setSession({ ready: false, expiresAt: null, pending: false });
        setMessage('');
        setError('');
      }
    });
    const host = window as unknown as { ethereum?: unknown; binancew3w?: { ethereum?: unknown } };
    c.start(window, host.ethereum, host.binancew3w?.ethereum);
    const qr = new BinanceQrProvider();
    c.addRemoteWallet(
      { id: BINANCE_QR_ID, name: 'Binance App 手機掃碼', rdns: 'com.binance.wallet.qr' },
      qr,
      () => qr.endSession(),
    );
    const leave = () => {
      service.current?.close();
      c.disconnect();
    };
    window.addEventListener('pagehide', leave);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    setNow(Date.now());
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', leave);
      service.current?.close();
      stop();
      if (postWriteRefresh.current) clearTimeout(postWriteRefresh.current);
      c.dispose();
      qr.endSession();
      control.current = null;
    };
  }, []);
  useEffect(() => {
    const s = service.current;
    if (!s || !s.binding.isCurrent()) return;
    return s.watch(
      coin,
      (state, view) => {
        if (service.current !== s || coinRef.current !== coin) return;
        setLive(state);
        // Reconciled order facts remain visible even when secondary balance reads are deferred.
        if (!view && state.phase !== 'syncing')
          void s.journal
            .all(s.binding.account)
            .then((journals) => {
              if (service.current === s) setDashboard((d) => (d ? { ...d, journals } : d));
            })
            .catch(() => undefined);
        if (view) {
          refreshEpoch.current++;
          setDashboard(view);
          if (recordTabRef.current === 'fills') void refreshFills(s);
          if (!busyRef.current) setMessage('');
          if (
            !view.journals.some(
              (j) =>
                j.intents.some((i) => i.phase === 'unknown') ||
                j.cancels.some((c) => c.phase === 'unknown'),
            )
          )
            setError((e) =>
              ['ORDER_RESULT_UNKNOWN', 'CANCEL_RESULT_UNKNOWN'].includes(e) ? '' : e,
            );
        }
      },
      (reports) => {
        if (service.current !== s) return;
        const started = performance.now();
        setOrderReports((rows) => mergeOrderUpdates(rows, reports));
        setOperations((rows) => rows.map((op) => applyOrderReports(op, reports)));
        // New exchange facts supersede the previous static receipt beside the ticket.
        setMessage('');
        afterPaint('order.push.visible', started);
      },
    );
  }, [liveEpoch, coin]);
  useEffect(() => {
    const s = service.current;
    if (recordTab === 'history' && s && historyStatus === 'idle') void refreshOrderHistory(s);
  }, [recordTab, liveEpoch, historyStatus]);
  useEffect(() => {
    const s = service.current;
    if (!s) return;
    return s.queue.subscribe((rows) => {
      if (service.current === s) setQueueWork(rows);
    });
  }, [liveEpoch]);
  const connected = wallet?.status === 'connected';
  const ready = session.ready && session.expiresAt !== null && now < session.expiresAt;
  async function run(task: () => Promise<void>, action: 'review' | 'submit' | 'other' = 'other') {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setOperation(action);
    refreshEpoch.current++;
    setError('');
    setMessage('');
    try {
      await task();
    } catch (e) {
      if (control.current?.getSnapshot().status === 'connected')
        setError(
          e instanceof Error && /^[A-Z0-9_]+$/.test(e.message) ? e.message : 'REQUEST_FAILED',
        );
      const s = service.current;
      if (s) {
        try {
          const journals = await s.journal.all(s.binding.account);
          if (service.current === s) setDashboard((d) => (d ? { ...d, journals } : d));
        } catch {
          /* Keep the original storage/transport error visible. */
        }
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
      const s = service.current;
      if (s) setSession(s.session);
    }
  }
  async function refresh(s: ExecutionTrading, market = coinRef.current, automatic = false) {
    const running = dashboardRequest.current;
    if (running?.service === s && running.coin === market) {
      running.again = true;
      return;
    }
    running?.controller.abort();
    const request = { service: s, coin: market, controller: new AbortController(), again: false };
    dashboardRequest.current = request;
    const epoch = ++refreshEpoch.current,
      started = performance.now();
    try {
      const view = await s.dashboard(market, request.controller.signal, automatic);
      recordTiming('background.sync', started);
      if (service.current === s && coinRef.current === market && epoch === refreshEpoch.current)
        setDashboard(view);
    } finally {
      if (dashboardRequest.current === request) {
        dashboardRequest.current = null;
        if (request.again && service.current === s && coinRef.current === market)
          void refresh(s, market, automatic).catch(() => undefined);
      }
    }
  }
  async function refreshFills(s: ExecutionTrading, force = false) {
    if (fillsRequest.current?.service === s) {
      if (force) fillsRequest.current.again = true;
      return;
    }
    const request = { service: s, again: false };
    fillsRequest.current = request;
    const epoch = ++fillsEpoch.current;
    setFillsStatus('loading');
    try {
      const recent = await s.recentFills(!force);
      if (service.current === s && epoch === fillsEpoch.current) {
        setFills(recent);
        setFillsStatus('ready');
      }
    } catch {
      if (service.current === s && epoch === fillsEpoch.current) setFillsStatus('error');
    } finally {
      if (fillsRequest.current === request) {
        fillsRequest.current = null;
        if (request.again && service.current === s) void refreshFills(s);
      }
    }
  }
  async function refreshOrderHistory(s: ExecutionTrading) {
    if (historyRequest.current === s) return;
    historyRequest.current = s;
    setHistoryStatus('loading');
    try {
      const recent = await s.recentOrders();
      if (service.current !== s) return;
      setOrderReports((rows) => mergeOrderUpdates(rows, recent.rows));
      setHistoryAtLimit(recent.atLimit);
      setHistoryStatus('ready');
    } catch {
      if (service.current === s) setHistoryStatus('error');
    } finally {
      if (historyRequest.current === s) historyRequest.current = null;
    }
  }
  async function afterSubmission(s: ExecutionTrading) {
    // The acknowledgement is already persisted. Display refresh must not prolong the action lock.
    const journals = await s.journal.all(s.binding.account).catch(() => null);
    if (service.current !== s) return;
    if (journals) setDashboard((d) => (d ? { ...d, journals } : d));
    // Receipts and order reports already paint immediately. Coalesce secondary balance/history reads.
    if (postWriteRefresh.current) return;
    postWriteRefresh.current = setTimeout(() => {
      postWriteRefresh.current = null;
      if (service.current !== s) return;
      if (recordTabRef.current === 'fills') void refreshFills(s, true);
      // One coordinator owns post-write recovery + balances; no competing dashboard sweep.
      s.requestSync();
    }, 1200);
  }
  async function connect(id: string) {
    await control.current!.connect(id);
    if (control.current!.getSnapshot().status !== 'connected') return;
    service.current?.close();
    const s = new ExecutionTrading(control.current!.signingBinding());
    service.current = s;
    // The stream owns initial recovery; do not run a duplicate unbounded history sweep.
    setLiveEpoch((v) => v + 1);
    await refresh(s);
  }
  function closeReview() {
    reviewRequest.current?.abort();
    reviewRequest.current = null;
    setReviewDraft(null);
    setPreview(null);
    setReviewWait(null);
  }
  async function reviewOrder() {
    const s = service.current;
    if (!s || busyRef.current) return;
    closeReview();
    const request = new AbortController();
    reviewRequest.current = request;
    const context = { coin, draft: { ...draft } };
    const started = performance.now();
    setReviewDraft(context);
    setError('');
    afterPaint('review.visible', started);
    await yieldFeedback();
    try {
      const value = await s.preview(
        context.coin,
        context.draft,
        request.signal,
        undefined,
        undefined,
        (retryAfterMs) => {
          if (service.current === s && reviewRequest.current === request && !request.signal.aborted)
            setReviewWait(
              retryAfterMs > 0 ? { until: Date.now() + retryAfterMs, stopped: false } : null,
            );
        },
      );
      if (
        service.current === s &&
        reviewRequest.current === request &&
        coinRef.current === context.coin
      ) {
        setReviewWait(null);
        setPreview(value);
      }
    } catch (e) {
      if (request.signal.aborted || service.current !== s) return;
      if (e instanceof RateLimitWaitError) {
        reviewRequest.current = null;
        setReviewWait({ until: Date.now() + e.retryAfterMs, stopped: true });
        return;
      }
      closeReview();
      setError(e instanceof Error && /^[A-Z0-9_]+$/.test(e.message) ? e.message : 'REQUEST_FAILED');
    }
  }
  function patchOperation(id: string, patch: Partial<FeedbackOperation>) {
    setOperations((rows) =>
      rows.map((r) => {
        if (r.id !== id) return r;
        if (
          patch.phase &&
          (terminal(r.phase) || (r.phase === 'partially_filled' && patch.phase === 'open'))
        )
          return r;
        return { ...r, ...patch, updated: Date.now() };
      }),
    );
  }
  function operationLabel(op: FeedbackOperation) {
    if (op.phase === 'throttled') return t('等待請求額度', 'Waiting for request capacity');
    if (op.phase === 'queued') return t('排隊中', 'Queued');
    if (op.phase === 'withdrawn') return t('已移出佇列', 'Removed from queue');
    if (op.phase === 'checking' || op.phase === 'sending')
      return op.kind === 'cancel' ? t('撤單中', 'Canceling') : t('提交中', 'Submitting');
    if (op.phase === 'confirming') return t('確認中', 'Confirming');
    if (op.phase === 'failed') return t('未送出', 'Not sent');
    return phase(op.phase);
  }
  function startOperation(
    s: ExecutionTrading,
    input: Pick<FeedbackOperation, 'kind' | 'coin' | 'draft' | 'oid'>,
  ) {
    if (busyRef.current || service.current !== s) return null;
    const cancelKey = `${input.coin}:${input.oid}`;
    if (input.kind === 'cancel' && cancelKeys.current.has(cancelKey)) return null;
    if (input.kind === 'cancel') cancelKeys.current.add(cancelKey);
    const op: FeedbackOperation = {
      ...input,
      draft: {
        side: input.draft.side,
        price: input.draft.price,
        quantity: input.draft.quantity,
        reduceOnly: input.draft.reduceOnly,
      },
      id: crypto.randomUUID(),
      phase: 'queued',
      started: Date.now(),
      updated: Date.now(),
    };
    writeRef.current.add(op.id);
    setWriteBusy(true);
    refreshEpoch.current++;
    dashboardRequest.current?.controller.abort();
    dashboardRequest.current = null;
    setOperations((rows) => [...rows.filter((r) => !terminal(r.phase) || r.oid !== undefined), op]);
    setRecordTab('orders');
    setRecordsCollapsed(false);
    setError('');
    setMessage('');
    sound.current?.play(op.id, 'tap');
    afterPaint(input.kind === 'submit' ? 'submit.feedback' : 'cancel.feedback', performance.now());
    return op;
  }
  function observeOperation(s: ExecutionTrading, op: FeedbackOperation) {
    const queued = performance.now();
    let preflight = queued;
    let signing = preflight,
      sending = preflight;
    return (progress: OperationProgress) => {
      if (service.current !== s) return;
      if (progress.stage === 'checking') {
        if (preflight === queued)
          recordTiming(op.kind === 'submit' ? 'submit.queue' : 'cancel.queue', queued);
        preflight = progress.at;
      }
      if (progress.stage === 'signing') {
        recordTiming(op.kind === 'submit' ? 'submit.preflight' : 'cancel.preflight', preflight);
        signing = progress.at;
      }
      if (progress.stage === 'sending') {
        recordTiming(op.kind === 'submit' ? 'submit.signing' : 'cancel.signing', signing);
        sending = progress.at;
      }
      if (progress.stage === 'receipt') {
        receipts.current.set(op.id, progress.at);
        recordTiming(op.kind === 'submit' ? 'submit.exchange' : 'cancel.exchange', sending);
      }
      patchOperation(op.id, {
        ...(progress.clientIntentId ? { intentId: progress.clientIntentId } : {}),
        ...(progress.cloid ? { cloid: progress.cloid } : {}),
        ...(progress.stage === 'throttled' ? { phase: 'throttled' } : {}),
        ...(progress.stage === 'queued' ? { phase: 'queued' } : {}),
        ...(progress.stage === 'checking' ? { phase: 'checking' } : {}),
        ...(progress.stage === 'sending' ? { phase: 'sending' } : {}),
      });
    };
  }
  async function operationError(s: ExecutionTrading, op: FeedbackOperation, e: unknown) {
    if (service.current !== s) return;
    const code =
      e instanceof Error && /^[A-Z0-9_]+$/.test(e.message) ? e.message : 'REQUEST_FAILED';
    patchOperation(op.id, {
      phase:
        code === 'QUEUE_REMOVED'
          ? 'withdrawn'
          : code.includes('RESULT_UNKNOWN')
            ? 'confirming'
            : 'failed',
      error: code,
    });
    setError(code);
    // No replay: read persisted outcome and let bounded background reconciliation continue.
    const journals = await s.journal.all(s.binding.account).catch(() => null);
    if (journals && service.current === s) {
      setDashboard((d) => (d ? { ...d, journals } : d));
      if (op.kind === 'cancel') {
        const cancel = journals
          .flatMap((j) => j.cancels)
          .find((c) => c.oid === op.oid && c.phase === 'unknown');
        if (cancel) patchOperation(op.id, { cancelId: cancel.id });
      }
    }
  }
  function removeQueued(id: string) {
    // Explicitly removing an earlier item is the user's latest action.
    setOperations((rows) => {
      const item = rows.find((r) => r.id === id);
      return item ? [...rows.filter((r) => r.id !== id), { ...item, dismissed: false }] : rows;
    });
    void service.current?.queue.remove(operations.find((op) => op.id === id)?.queueId ?? id);
  }
  function finishWrite(s: ExecutionTrading, op: FeedbackOperation) {
    receipts.current.delete(op.id);
    writeRef.current.delete(op.id);
    if (op.kind === 'cancel') cancelKeys.current.delete(`${op.coin}:${op.oid}`);
    setWriteBusy(writeRef.current.size > 0);
    if (service.current === s) {
      setSession(s.session);
      void afterSubmission(s);
    }
  }

  function beginBatch(
    kind: 'order' | 'cancel',
    drafts: DraftInput[],
    oids: number[],
  ): BatchLifecycle {
    const s = service.current!;
    const ops: FeedbackOperation[] = drafts.map((draft, index) => ({
      id: crypto.randomUUID(),
      kind: kind === 'order' ? 'submit' : 'cancel',
      coin,
      draft: { ...draft },
      oid: oids[index],
      phase: 'queued',
      started: Date.now(),
      updated: Date.now(),
    }));
    for (const op of ops) {
      writeRef.current.add(op.id);
      if (op.kind === 'cancel') cancelKeys.current.add(`${op.coin}:${op.oid}`);
    }
    setWriteBusy(true);
    setOperations((old) => [...old, ...ops]);
    setRecordTab('orders');
    setRecordsCollapsed(false);
    refreshEpoch.current++;
    dashboardRequest.current?.controller.abort();
    dashboardRequest.current = null;
    const ids = new Map(ops.map((op, index) => [op.id, index]));
    sound.current?.play(ops[0]!.id, 'tap');
    return {
      observe: (p) => {
        if (service.current !== s) return;
        setOperations((old) =>
          old.map((op) => {
            const index = ids.get(op.id);
            if (index === undefined || terminal(op.phase)) return op;
            const child = p.children?.[index];
            return {
              ...op,
              ...(p.queueId ? { queueId: p.queueId } : {}),
              ...(child?.clientIntentId ? { intentId: child.clientIntentId } : {}),
              ...(child?.cloid ? { cloid: child.cloid } : {}),
              phase:
                p.stage === 'receipt'
                  ? 'confirming'
                  : ['queued', 'checking', 'throttled', 'sending'].includes(p.stage)
                    ? (p.stage as FeedbackPhase)
                    : op.phase,
            };
          }),
        );
      },
      finish: (result, failure) => {
        for (const op of ops) {
          writeRef.current.delete(op.id);
          if (op.kind === 'cancel') cancelKeys.current.delete(`${op.coin}:${op.oid}`);
        }
        if (service.current !== s) return;
        const code = failure instanceof Error ? failure.message : '';
        setOperations((old) =>
          old.map((op) => {
            const index = ids.get(op.id);
            if (index === undefined || terminal(op.phase)) return op;
            const intent = result?.intents[index],
              cancel = result?.cancels[index];
            const next = intent?.phase ?? cancel?.phase;
            return {
              ...op,
              ...(intent
                ? {
                    intentId: intent.clientIntentId,
                    cloid: intent.cloid,
                    oid: intent.oid ?? undefined,
                  }
                : {}),
              ...(cancel ? { cancelId: cancel.id } : {}),
              phase:
                next && !['prepared', 'unknown', 'abandoned'].includes(next)
                  ? (next as FeedbackPhase)
                  : code === 'QUEUE_REMOVED'
                    ? 'withdrawn'
                    : failure && !code.includes('RESULT_UNKNOWN')
                      ? 'failed'
                      : 'confirming',
              ...(code ? { error: code } : {}),
            };
          }),
        );
        setWriteBusy(writeRef.current.size > 0);
        setSelectedOids([]);
        void afterSubmission(s);
      },
    };
  }
  async function submitOrder(p: TradingPreview) {
    const s = service.current;
    if (!s || confirmedPreviews.current.has(p)) return;
    confirmedPreviews.current.add(p);
    const op = startOperation(s, {
      kind: 'submit',
      coin: p.market.reference.key.coin,
      draft: p.draft,
    });
    if (!op) return;
    closeReview();
    const started = performance.now();
    try {
      const result = await s.submit(p, observeOperation(s, op), op.id);
      recordTiming('submit.receipt', started);
      if (service.current !== s) return;
      patchOperation(op.id, {
        intentId: result.clientIntentId,
        oid: result.oid ?? undefined,
        phase:
          result.phase === 'unknown'
            ? 'confirming'
            : result.phase === 'prepared' || result.phase === 'abandoned'
              ? 'failed'
              : result.phase,
      });
      // A late acceptance must not overwrite a newer cancellation shown by the stream.
      setMessage(
        result.phase === 'filled' ? t('訂單狀態：', 'Order status: ') + phase(result.phase) : '',
      );
      if (result.phase === 'filled' && coinRef.current === op.coin)
        setRecordTab((tab) => (tab === 'orders' ? 'fills' : tab));
      afterPaint('receipt.visible', receipts.current.get(op.id) ?? performance.now());
      receipts.current.delete(op.id);
    } catch (e) {
      await operationError(s, op, e);
    } finally {
      finishWrite(s, op);
    }
  }
  async function cancelOrder(order: VisibleOrder) {
    const s = service.current;
    if (!s || order.oid === null) return;
    const op = startOperation(s, {
      kind: 'cancel',
      coin: order.coin,
      oid: order.oid,
      draft: {
        side: order.side === 'B' ? 'buy' : 'sell',
        price: order.limitPx,
        quantity: order.sz,
        reduceOnly: false,
      },
    });
    if (!op) return;
    try {
      const result = await s.cancel(order.coin, order.oid, observeOperation(s, op), op.id);
      if (service.current !== s) return;
      patchOperation(op.id, {
        cancelId: result.record.id,
        phase: result.acknowledgement === 'rejected' ? 'rejected' : 'confirming',
      });
      afterPaint('receipt.visible', receipts.current.get(op.id) ?? performance.now());
      receipts.current.delete(op.id);
      if (result.acknowledgement !== 'rejected') {
        const started = performance.now();
        // Exactly one immediate target read; any remaining uncertainty uses existing bounded recovery.
        void s
          .recoverCancel(result.scope, result.record.id)
          .then((record) => {
            recordTiming('cancel.status', started);
            if (service.current !== s) return;
            const next: FeedbackPhase =
              record.phase === 'unknown' || record.phase === 'prepared'
                ? 'confirming'
                : record.phase === 'abandoned'
                  ? 'failed'
                  : record.phase;
            patchOperation(op.id, { phase: next });
            setMessage(t('撤單狀態：', 'Cancellation status: ') + phase(record.phase));
            afterPaint('receipt.visible', performance.now());
            // The stream coordinator reconciles the intent/fills once. A second recovery here
            // used to race that coordinator and duplicate account-wide history reads.
            s.requestOrderSync(order.oid!);
            void afterSubmission(s);
          })
          .catch(() => {
            /* outcome stays confirming; never resend */
          });
      }
    } catch (e) {
      await operationError(s, op, e);
    } finally {
      finishWrite(s, op);
    }
  }
  useEffect(() => {
    if (!dashboard) return;
    setOperations((rows) => {
      const next = rows.map((op) => reconcileFeedback(op, dashboard.journals));
      return next.some((op, i) => op !== rows[i]) ? next : rows;
    });
  }, [dashboard]);
  useEffect(() => {
    if (!preview || !dashboard || dashboard.receivedAt < preview.expiresAt - 15_000) return;
    const position =
      dashboard.clearing?.assetPositions.find((r) => r.position.coin === coin)?.position.szi ?? '0';
    if (
      preview.market.reference.revision !== dashboard.market.reference.revision ||
      (dashboard.clearing && preview.positionSize !== position)
    ) {
      closeReview();
      setError('PREVIEW_CHANGED');
    }
  }, [dashboard, preview, coin]);
  useEffect(() => {
    for (const op of operations) {
      if (['open', 'partially_filled', 'filled', 'canceled'].includes(op.phase))
        sound.current?.play(op.id, 'success');
      else if (
        ['failed', 'rejected'].includes(op.phase) ||
        (op.phase === 'confirming' && now - op.started > 3000)
      )
        sound.current?.play(op.id, 'attention');
    }
  }, [operations, now]);
  const edit = (patch: Partial<DraftInput>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setPreview(null);
  };
  const position = dashboard?.clearing?.assetPositions.find(
    (p) => p.position.coin === coin,
  )?.position;
  const phase = (value: string) => phases[value]?.[lang === 'zh' ? 0 : 1] ?? value;
  const symbol = coin.replace('xyz:', '');
  const fundingPool =
    dashboard?.funding?.mode === 'unified'
      ? 'unified:USDC'
      : `standard:${coin.includes(':') ? 'xyz' : ''}:USDC`;
  const heldFunds = reservedFunds(
    queueWork.filter((w) => w.state !== 'released'),
    fundingPool,
    now,
  );
  const availableAfterReservations = dashboard?.funding
    ? spendableFunds(dashboard.funding.available, heldFunds)
    : null;
  const queuedOps = operations.filter((op) =>
    ['queued', 'throttled', 'checking', 'sending'].includes(op.phase),
  );
  const quote = market.quotes[coin];
  const marketOrders = useMemo(
    () =>
      visibleOrders(
        coin,
        dashboard?.orders ?? [],
        operations,
        dashboard?.journals ?? [],
        now,
        orderReports,
      ),
    [dashboard, operations, coin, now, orderReports],
  );
  const trial = EXECUTION_PROFILE.trial;
  const owned = (oid: number | null) =>
    !trial ||
    (oid !== null &&
      queueWork.some(
        (w) =>
          w.scope.account === service.current?.binding.account &&
          w.kind === 'order' &&
          w.trial?.run === trial.id &&
          !w.trial.closed &&
          w.oid === oid,
      ));
  const cancellable = marketOrders.filter(
    (o) => owned(o.oid) && o.oid !== null && !terminal(o.phase) && !inFlight(o.phase),
  );
  const selectedOrders = cancellable
    .filter((o) => selectedOids.includes(o.oid!))
    .map((o) => ({
      oid: o.oid!,
      draft: {
        side: o.side === 'B' ? ('buy' as const) : ('sell' as const),
        price: o.limitPx,
        quantity: o.sz,
        reduceOnly: false,
      },
    }));
  const feedback = operations
    .filter(
      (op) =>
        !op.dismissed &&
        (!terminal(op.phase) ||
          now - op.updated < 4000 ||
          op.phase === 'failed' ||
          op.phase === 'rejected'),
    )
    .at(-1);
  const book = market.chart.book;
  const bookFresh = !!book && !market.chart.bookStale;
  const quoteFresh = !!quote && !market.chart.quoteStale;
  const number = (v: string | undefined, digits = 2) =>
    v === undefined
      ? '—'
      : Number(v).toLocaleString(lang === 'zh' ? 'zh-TW' : 'en-US', {
          maximumFractionDigits: digits,
        });
  const percent = (q: typeof quote) =>
    q?.prevDayPx ? (Number(q.markPx) / Number(q.prevDayPx) - 1) * 100 : null;
  const change = percent(quote);
  const priceInput = normalizeDecimalInput(draft.price),
    quantityInput = normalizeDecimalInput(draft.quantity);
  const notional = priceInput && quantityInput ? multiplyExact(priceInput, quantityInput) : null;
  function chooseMarket(c: DisplayCoin) {
    if (c === coin) return;
    closeReview();
    coinRef.current = c;
    setCoin(c);
    setPreview(null);
    setDashboard(null);
    setLive(null);
    setError('');
    setMessage('');
    setDraft({ side: 'buy', price: '', quantity: '', reduceOnly: false });
    if (service.current) void refresh(service.current, c).catch(() => undefined);
  }
  function selectRecord(tab: RecordTab) {
    setRecordsCollapsed(false);
    setRecordTab(tab);
    if (tab === 'fills' && service.current) void refreshFills(service.current, true);
  }
  const syncLabel =
    live?.phase === 'live' && live.lastSyncAt !== null && now - live.lastSyncAt < 60000
      ? 'LIVE'
      : live?.phase === 'syncing'
        ? t('正在核對訂單與成交', 'Reconciling orders and fills')
        : live?.phase === 'degraded'
          ? t('同步降級', 'Degraded')
          : t('連接中', 'Connecting');
  return (
    <div
      className="sp-terminal"
      data-sp-theme="deep-sea-blue"
      lang={lang === 'zh' ? 'zh-Hant' : 'en'}
    >
      <a className="sp-skip" href="#ticket">
        {t('跳至交易面板', 'Skip to order ticket')}
      </a>
      <header className="sp-header">
        <Link href="/trade" className="sp-brand">
          StockPerp<span>.</span>
        </Link>
        <h1>{isMainnet ? t('主網交易', 'Mainnet trading') : t('測試網交易', 'Testnet trading')}</h1>
        <div className="sp-header-actions">
          <span className="sp-network">
            {t('測試網', 'TESTNET')}
            {isMainnet &&
              (isPreviewBuild ? t(' · 預覽', ' · PREVIEW') : t(' · 受控驗收', ' · CONTROLLED'))}
          </span>
          <button className="sp-language" onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
            {lang === 'zh' ? 'English' : '繁體中文'}
          </button>
          <button
            ref={accountButton}
            className="sp-account-button"
            onClick={() => setAccountOpen(true)}
            aria-label={t('開啟帳戶面板', 'Open account panel')}
          >
            <PersonIcon aria-hidden="true" />
            {connected
              ? wallet.address?.slice(0, 6) + '…' + wallet.address?.slice(-4)
              : t('連接錢包', 'Connect wallet')}
          </button>
        </div>
      </header>
      <nav className="sp-rail" aria-label={t('主要導覽', 'Main navigation')}>
        <a href="#markets">
          <BarChartIcon aria-hidden="true" />
          <span>{t('行情', 'Markets')}</span>
        </a>
        <a href="#ticket" aria-current="page">
          <ArrowRightIcon aria-hidden="true" />
          <span>{t('交易', 'Trade')}</span>
        </a>
        <button onClick={() => setAccountOpen(true)}>
          <PersonIcon aria-hidden="true" />
          <span>{t('帳戶', 'Account')}</span>
        </button>
        <Link
          href={isMainnet ? EXECUTION_PROFILE.officialUrl : '/market-check'}
          className="sp-tools-link"
          title={t('市場核對工具', 'Market inspection tools')}
        >
          <ExternalLinkIcon aria-hidden="true" />
          <span>{t('工具', 'Tools')}</span>
        </Link>
      </nav>
      <main className="sp-workspace" id="markets" data-records-collapsed={recordsCollapsed}>
        <section className="sp-instrument" aria-label={t('目前市場', 'Current market')}>
          <div className="sp-instrument-name">
            <h2>
              <MarketSelector
                coin={coin}
                disabled={false}
                language={lang}
                onSelect={chooseMarket}
                onOpenChange={setWatchlistOpen}
                markets={DISPLAY_COINS.map((c) => {
                  const q = market.quotes[c],
                    pct = percent(q),
                    fresh = !!q && now - q.receivedAt < 40000;
                  return {
                    coin: c,
                    price: number(q?.markPx),
                    change: !q
                      ? '—'
                      : !fresh
                        ? t('已陳舊', 'Stale')
                        : pct === null
                          ? '—'
                          : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%',
                    trend: fresh && pct !== null ? (pct >= 0 ? 'sp-positive' : 'sp-negative') : '',
                  };
                })}
              />
            </h2>
            <span>
              {coin} · Hyperliquid {isMainnet ? 'Mainnet' : 'Testnet'}
            </span>
          </div>
          <div className="sp-price">
            <strong>{number(quote?.markPx)}</strong>
            <span>{t('標記價', 'Mark price')} · USD</span>
          </div>
          <div className="sp-day-change">
            <strong className={change !== null && change >= 0 ? 'sp-positive' : 'sp-negative'}>
              {change === null ? '—' : (change >= 0 ? '+' : '') + change.toFixed(2) + '%'}
            </strong>
            <span>{t('24h 標記價變動', '24h mark change')}</span>
          </div>
          <div className="sp-day-volume">
            <strong>{number(quote?.dayNtlVlm, 0)}</strong>
            <span>{t('24h 成交額', '24h volume')} · USD</span>
          </div>
          <div className="sp-chart-toolbar">
            <div role="group" aria-label={t('圖表週期', 'Chart interval')}>
              {(['15m', '1h', '4h', '1d'] as const).map((i) => (
                <button key={i} onClick={() => setIntervalChoice(i)} aria-pressed={interval === i}>
                  {i === '15m'
                    ? t('15分', '15m')
                    : i === '1h'
                      ? t('1小時', '1h')
                      : i === '4h'
                        ? t('4小時', '4h')
                        : t('日線', '1d')}
                </button>
              ))}
              <button
                ref={depthButton}
                aria-expanded={depthOpen}
                aria-label={t('開啟盤口', 'Open depth')}
                aria-pressed={depthOpen}
                onClick={() => setDepthOpen((open) => !open)}
              >
                {t('盤口', 'Depth')}
              </button>
            </div>
            <span data-testid="market-status">
              {quoteFresh
                ? market.chart.phase === 'live'
                  ? t('行情即時', 'Live market')
                  : t('報價快照', 'Quote snapshot')
                : quote
                  ? t('報價已陳舊', 'Quote stale')
                  : t('等待報價', 'Waiting for quote')}
              {quote &&
                ' · ' + new Date(quote.receivedAt).toLocaleTimeString('en-GB', { hour12: false })}
            </span>
          </div>
        </section>
        <div className="sp-chart-stage" data-depth-open={depthOpen && wideDepth}>
          <MarketChart
            identity={market.chart.key}
            candles={market.chart.candles}
            orders={marketOrders.filter(
              (o): o is VisibleOrder & { oid: number } => o.oid !== null && !terminal(o.phase),
            )}
            loading={market.chart.loading}
            failed={market.chart.failed}
            language={lang}
          />
          {depthOpen && wideDepth && (
            <DepthPanel
              snapshot={market.chart}
              language={lang}
              busy={busy}
              onClose={() => {
                setDepthOpen(false);
                depthButton.current?.focus();
              }}
              onPrice={(price) => edit({ price })}
            />
          )}
        </div>
        <div className="sp-records" data-collapsed={recordsCollapsed}>
          <div className="sp-record-heading">
            <div
              className="sp-record-tabs"
              role="tablist"
              aria-label={t('交易記錄', 'Trading records')}
            >
              {recordTabs.map((tab, index) => (
                <button
                  key={tab}
                  id={'tab-' + tab}
                  role="tab"
                  aria-controls={'panel-' + tab}
                  aria-selected={recordTab === tab}
                  tabIndex={recordTab === tab ? 0 : -1}
                  onClick={() => selectRecord(tab)}
                  onKeyDown={(e) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
                    e.preventDefault();
                    const tabs = recordTabs;
                    const next =
                      e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? tabs.length - 1
                          : (index + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
                    selectRecord(tabs[next]!);
                    document.getElementById('tab-' + tabs[next])?.focus();
                  }}
                >
                  {tab === 'orders'
                    ? t('目前委託', 'Open orders') +
                      (dashboard?.orders
                        ? ' ' + marketOrders.filter((order) => !terminal(order.phase)).length
                        : '')
                    : tab === 'positions'
                      ? t('目前持倉', 'Positions')
                      : tab === 'fills'
                        ? t('成交記錄', 'Trade history')
                        : t('歷史訂單', 'Order history')}
                </button>
              ))}
            </div>
            <button
              className="sp-record-toggle"
              aria-expanded={!recordsCollapsed}
              aria-controls="record-panels"
              aria-label={t(
                recordsCollapsed ? '展開交易記錄' : '收起交易記錄',
                recordsCollapsed ? 'Expand trading records' : 'Collapse trading records',
              )}
              title={t(
                recordsCollapsed ? '展開交易記錄' : '收起交易記錄',
                recordsCollapsed ? 'Expand trading records' : 'Collapse trading records',
              )}
              onClick={() => setRecordsCollapsed((value) => !value)}
            >
              {recordsCollapsed ? (
                <ChevronUpIcon aria-hidden="true" />
              ) : (
                <ChevronDownIcon aria-hidden="true" />
              )}
            </button>
          </div>
          <div className="sp-record-panels" id="record-panels" hidden={recordsCollapsed}>
            <section
              id="panel-orders"
              role="tabpanel"
              aria-labelledby="tab-orders"
              hidden={recordTab !== 'orders'}
            >
              <h2>{t('未成交委託', 'Open orders')}</h2>
              {dashboard?.orders === null && (
                <p>{t('委託查詢失敗，請更新。', 'Open orders unavailable. Refresh to retry.')}</p>
              )}
              {!connected && (
                <p className="sp-empty">
                  {t('連接錢包後查看測試網委託。', 'Connect your wallet to view testnet orders.')}
                </p>
              )}
              {connected && dashboard?.orders && !marketOrders.length && (
                <p className="sp-empty">
                  {t('此市場暫無未成交委託', 'No open orders in this market')}
                  <button className="sp-record-link" onClick={() => selectRecord('fills')}>
                    {t('查看成交記錄', 'View trade history')}
                  </button>
                  <button className="sp-inline-link" onClick={() => selectRecord('history')}>
                    {t('查看已撤銷與歷史訂單', 'View canceled orders and history')}
                  </button>
                </p>
              )}
              {cancellable.length > 1 && (
                <div className="sp-batch-toolbar">
                  <button
                    disabled={!ready || busy}
                    onClick={() =>
                      setSelectedOids(
                        selectedOrders.length ? [] : cancellable.slice(0, 100).map((o) => o.oid!),
                      )
                    }
                  >
                    {selectedOrders.length
                      ? t('清除選取', 'Clear selection')
                      : t('選取本頁（最多 100 筆）', 'Select up to 100')}
                  </button>
                  <button
                    disabled={!ready || busy || selectedOrders.length < 2}
                    onClick={() => setBatchCancelMode('cancel')}
                  >
                    {t('撤銷已選', 'Cancel selected')} ({selectedOrders.length})
                  </button>
                </div>
              )}
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Coin / OID</th>
                      <th>{t('方向', 'Side')}</th>
                      <th>{t('限價', 'Limit')}</th>
                      <th>{t('剩餘數量', 'Remaining')}</th>
                      <th>{t('狀態', 'Status')}</th>
                      <th>{t('操作', 'Action')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {marketOrders.map((o) => (
                      <tr key={o.key} data-testid="execution-order" data-phase={o.phase}>
                        <td>
                          {owned(o.oid) &&
                            o.oid !== null &&
                            !terminal(o.phase) &&
                            !inFlight(o.phase) && (
                              <input
                                type="checkbox"
                                className="sp-order-select"
                                aria-label={`${t('選取委託', 'Select order')} ${o.oid}`}
                                checked={selectedOrders.some((r) => r.oid === o.oid)}
                                disabled={
                                  !ready ||
                                  busy ||
                                  (!selectedOids.includes(o.oid) && selectedOrders.length >= 100)
                                }
                                onChange={(e) =>
                                  setSelectedOids((ids) =>
                                    e.target.checked
                                      ? [...ids, o.oid!]
                                      : ids.filter((id) => id !== o.oid),
                                  )
                                }
                              />
                            )}
                          {o.coin} / {o.oid ?? '—'}
                          <small className="sp-order-mobile-status">
                            {o.operation && o.operation.phase === o.phase
                              ? operationLabel(o.operation)
                              : phase(o.phase)}
                          </small>
                        </td>
                        <td className={o.side === 'B' ? 'sp-positive' : 'sp-negative'}>
                          {o.side === 'B' ? t('買入', 'Buy') : t('賣出', 'Sell')}
                        </td>
                        <td>{o.limitPx}</td>
                        <td>{o.sz}</td>
                        <td>
                          <span className="sp-order-badge">
                            {o.operation && o.operation.phase === o.phase
                              ? operationLabel(o.operation)
                              : phase(o.phase)}
                          </span>
                        </td>
                        <td>
                          {owned(o.oid) &&
                            o.oid !== null &&
                            !terminal(o.phase) &&
                            !inFlight(o.phase) && (
                              <button disabled={!ready || busy} onClick={() => void cancelOrder(o)}>
                                {t('撤銷此單', 'Cancel order')}
                              </button>
                            )}
                          {o.operation && ['queued', 'throttled', 'checking'].includes(o.phase) && (
                            <button onClick={() => removeQueued(o.operation!.id)}>
                              {t('移出佇列', 'Remove from queue')}
                            </button>
                          )}
                          {o.operation && ['failed', 'withdrawn'].includes(o.phase) && (
                            <button
                              onClick={() => {
                                setDraft({ ...o.operation!.draft });
                                closeReview();
                              }}
                            >
                              {t('填回草稿', 'Restore draft')}
                            </button>
                          )}
                          {inFlight(o.phase) && (
                            <span className="sp-pending-dot" aria-hidden="true" />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section
              id="panel-positions"
              role="tabpanel"
              aria-labelledby="tab-positions"
              hidden={recordTab !== 'positions'}
            >
              <h2>{t('目前持倉', 'Current position')}</h2>
              {position && position.szi !== '0' ? (
                <PositionPanel
                  key={coin + '/' + position.szi}
                  position={position}
                  decimals={dashboard!.market.szDecimals}
                  mark={quoteFresh ? (quote?.markPx ?? null) : null}
                  price={priceInput}
                  checkedAt={dashboard!.receivedAt}
                  language={lang}
                  busy={busy || !!trial}
                  onPrepare={(patch) => {
                    document.getElementById('ticket')?.scrollIntoView({ block: 'start' });
                    edit(patch);
                  }}
                />
              ) : (
                <p>
                  {dashboard?.clearing === null
                    ? t('持倉暫時無法核對，正在重試。', 'Position is unavailable; retrying.')
                    : t('此市場無已核對持倉', 'No verified position in this market')}
                </p>
              )}
            </section>

            <section
              id="panel-fills"
              role="tabpanel"
              aria-labelledby="tab-fills"
              hidden={recordTab !== 'fills'}
            >
              <TradeHistory
                connected={connected}
                coin={coin}
                language={lang}
                recent={fills}
                status={fillsStatus}
                onRefresh={() => {
                  if (service.current) void refreshFills(service.current, true);
                }}
              />
            </section>

            <section
              id="panel-history"
              role="tabpanel"
              aria-labelledby="tab-history"
              hidden={recordTab !== 'history'}
            >
              <OrderHistory
                connected={connected && !!service.current}
                coin={coin}
                language={lang}
                rows={orderReports}
                journals={dashboard?.journals ?? []}
                status={historyStatus}
                atLimit={historyAtLimit}
                onRefresh={() => {
                  if (service.current) void refreshOrderHistory(service.current);
                }}
              />
              {connected && service.current && (
                <LocalArchive
                  key={service.current.binding.account}
                  journal={service.current.journal}
                  account={service.current.binding.account}
                  language={lang}
                />
              )}
              <details className="sp-recovery-details">
                <summary>{t('訂單核對詳情', 'Reconciliation details')}</summary>
                <h2>{t('本站訂單與恢復記錄', 'Local orders and recovery')}</h2>
                <p className="muted">
                  {t(
                    '訂單推送會觸發自動核對；重新連接相同帳戶也會恢復記錄。刷新只清除會話密鑰，不會取消交易所訂單。未知結果不會自動重發。',
                    'Order push triggers automatic reconciliation; reconnecting the same account also restores records. Refresh discards the session key without canceling exchange orders. Unknown outcomes are never automatically resent.',
                  )}
                </p>
                {dashboard?.journals.flatMap((j) =>
                  j.intents.map((i) => (
                    <p key={i.clientIntentId} data-testid="journal-row">
                      {i.seed.reference.key.coin} · {phase(i.phase)} · {t('已成交', 'Filled')}{' '}
                      {i.filledSize} / {i.seed.draft.quantity} · {i.oid ?? '—'}
                      <br />
                      <small className="wallet-address">{i.cloid}</small>
                      {i.fills.length > 0 && (
                        <>
                          <br />
                          <span data-testid="recorded-fees">
                            {t('已核對成交費：', 'Reconciled fill fees: ')}
                            {recordedFees(i.fills)} · {i.fills.length}
                            {t(' 筆成交', ' fills')}
                          </span>
                        </>
                      )}
                      {i.phase === 'rejected' && (
                        <>
                          <br />
                          <span className="notice">
                            {t(
                              '交易所已拒絕此單，沒有自動重送。請到官方測試網核對市場狀態、持倉限制與保證金。',
                              'The exchange rejected this order; it was not resent. Review market status, position limits and margin on the official testnet.',
                            )}
                          </span>
                        </>
                      )}
                    </p>
                  )),
                )}
                {dashboard?.journals.flatMap((j) =>
                  j.cancels.map((c) => (
                    <p key={c.id}>
                      {t('撤單', 'Cancel')} {c.oid} · {phase(c.phase)}
                    </p>
                  )),
                )}
              </details>
            </section>
          </div>
        </div>
      </main>
      <aside
        className="sp-ticket"
        id="ticket"
        aria-label={t('交易面板', 'Order ticket')}
        tabIndex={-1}
      >
        <div className="sp-ticket-title">
          <h2>{t('交易', 'Trade')}</h2>
          <span>GTC</span>
        </div>
        <p className="sp-ticket-market">
          {symbol} {t('永續', 'Perpetual')}
        </p>
        <div className="sp-side" role="group" aria-label={t('方向', 'Side')}>
          <button
            disabled={busy}
            aria-pressed={draft.side === 'buy'}
            onClick={() => edit({ side: 'buy' })}
          >
            {t('買入', 'Buy')}
          </button>
          <button
            disabled={busy}
            aria-pressed={draft.side === 'sell'}
            onClick={() => edit({ side: 'sell' })}
          >
            {t('賣出', 'Sell')}
          </button>
        </div>
        <div className="sp-order-type">
          {t('限價', 'Limit')}
          <span>
            {isMainnet
              ? t('開倉 10–100 USD / 單', 'Opening 10–100 USD / order')
              : t('10–100 測試 USD / 單', '10–100 test USD / order')}
          </span>
        </div>
        <label className="sp-field">
          {t('限價', 'Limit price')} (USD)
          <input
            aria-label="Limit price"
            type="text"
            inputMode="decimal"
            maxLength={128}
            disabled={busy}
            value={draft.price}
            onChange={(e) => edit({ price: e.target.value })}
            placeholder="0.00"
            autoComplete="off"
          />
        </label>
        <div className="sp-ticket-quotes" role="group" aria-label={t('快捷填價', 'Quick price')}>
          <button
            className="sp-bid"
            disabled={busy || !bookFresh || !book?.levels[0][0]}
            onClick={() => edit({ price: book!.levels[0][0]!.px })}
          >
            {t('填入買一', 'Use best bid')} <b>{book?.levels[0][0]?.px ?? '—'}</b>
          </button>
          <button
            className="sp-ask"
            disabled={busy || !bookFresh || !book?.levels[1][0]}
            onClick={() => edit({ price: book!.levels[1][0]!.px })}
          >
            {t('填入賣一', 'Use best ask')} <b>{book?.levels[1][0]?.px ?? '—'}</b>
          </button>
        </div>
        <label className="sp-field">
          {t('數量', 'Size')} ({symbol})
          <input
            aria-label="Size"
            type="text"
            inputMode="decimal"
            maxLength={128}
            disabled={busy}
            value={draft.quantity}
            onChange={(e) => edit({ quantity: e.target.value })}
            placeholder="0.00"
            autoComplete="off"
          />
        </label>
        <dl className="sp-ticket-numbers">
          <div>
            <dt>{t('可用測試 USDC', 'Available test USDC')}</dt>
            <dd>{availableAfterReservations ?? '—'}</dd>
          </div>
          <div>
            <dt>{t('訂單金額', 'Order value')}</dt>
            <dd>
              {notional ?? '—'} <small>USD</small>
            </dd>
          </div>
        </dl>
        <label className="check-consent">
          <input
            type="checkbox"
            disabled={busy || !!trial}
            checked={draft.reduceOnly}
            onChange={(e) => edit({ reduceOnly: e.target.checked })}
          />
          {t('僅減倉', 'Reduce only')}
        </label>
        <p className="sp-ticket-hint">
          {trial
            ? t(
                'BTC 小額測試：每筆 10–15 USD，最多兩筆，共 30 USD。',
                'BTC test: 10–15 USD each, up to two orders and 30 USD total.',
              )
            : t('提交前核對價格、數量與費用。', 'Review price, size and fees before submission.')}
        </p>
        {connected ? (
          <button
            className="sp-primary"
            ref={previewButton}
            disabled={busy}
            aria-label={t('核對並預覽', 'Review order')}
            onClick={() => void reviewOrder()}
          >
            {busy
              ? operation === 'submit'
                ? t('正在提交…', 'Submitting…')
                : operation === 'review'
                  ? t('正在核對…', 'Reviewing…')
                  : t('處理中…', 'Working…')
              : draft.side === 'buy'
                ? t('預覽買入', 'Preview buy')
                : t('預覽賣出', 'Preview sell')}
          </button>
        ) : (
          <button className="sp-primary" onClick={() => setAccountOpen(true)}>
            {t('連接錢包開始交易', 'Connect to trade')}
          </button>
        )}
        {connected && service.current && !trial && (
          <BatchTicket
            key={coin + service.current.binding.account}
            service={service.current}
            coin={coin}
            draft={draft}
            language={lang}
            ready={ready && !busy}
            mode={batchMode}
            setMode={setBatchMode}
            selected={selectedOrders}
            journals={dashboard?.journals ?? []}
            errorText={(code) =>
              (errors[code] ? networkText(errors[code]![lang === 'zh' ? 0 : 1]) : undefined) ??
              t(
                '核對未完成，這批操作尚未送出。請檢查價格與數量後重試。',
                'Validation failed. This batch was not sent. Check price and size, then review again.',
              )
            }
            begin={beginBatch}
          />
        )}
        {connected && service.current && (
          <BatchTicket
            cancelOnly
            key={'cancel:' + coin + service.current.binding.account}
            service={service.current}
            coin={coin}
            draft={draft}
            language={lang}
            ready={ready && !busy}
            mode={batchCancelMode}
            setMode={setBatchCancelMode}
            selected={selectedOrders}
            journals={dashboard?.journals ?? []}
            errorText={(code) =>
              (errors[code] ? networkText(errors[code]![lang === 'zh' ? 0 : 1]) : undefined) ??
              t(
                '核對未完成，這批操作尚未送出。請檢查價格與數量後重試。',
                'Validation failed. This batch was not sent. Check price and size, then review again.',
              )
            }
            begin={beginBatch}
          />
        )}
        {connected && (queuedOps.length > 0 || heldFunds !== '0') && (
          <section
            className="sp-execution-queue"
            data-testid="execution-queue"
            aria-label={t('待處理訂單', 'Pending actions')}
          >
            <div>
              <strong>
                {t('待處理', 'Pending')} {queuedOps.length}
              </strong>
              <span>
                {t('本地預留', 'Locally reserved')} {heldFunds} USDC
              </span>
            </div>
            <p>
              {t(
                '撤單優先。排隊項可移除；送出前會再次核對。',
                'Cancels take priority. Queued actions can be removed; orders are rechecked before sending.',
              )}
            </p>
            {queuedOps.map((op) => (
              <div
                className="sp-queue-item"
                key={op.id}
                data-testid="queue-item"
                data-phase={op.phase}
              >
                <span>
                  {op.coin} ·{' '}
                  {op.kind === 'cancel'
                    ? t('撤單', 'Cancel')
                    : op.draft.reduceOnly
                      ? t('減倉', 'Reduce')
                      : op.draft.side === 'buy'
                        ? t('買入', 'Buy')
                        : t('賣出', 'Sell')}{' '}
                  {op.draft.quantity} @ {op.draft.price} · {operationLabel(op)}
                </span>
                {['queued', 'throttled', 'checking'].includes(op.phase) && (
                  <button
                    aria-label={t('移除待處理操作', 'Remove pending action')}
                    onClick={() => removeQueued(op.id)}
                  >
                    {t('移除', 'Remove')}
                  </button>
                )}
              </div>
            ))}
          </section>
        )}
        {!accountOpen && (
          <>
            {error && (
              <p role="alert" data-testid="trade-error">
                {(errors[error] ? networkText(errors[error]![lang === 'zh' ? 0 : 1]) : undefined) ??
                  t(
                    '目前無法完成操作，請核對資料後重試：',
                    'Cannot complete the action; check data and retry: ',
                  ) + error}
              </p>
            )}
          </>
        )}
        <div aria-live="polite" className={busy || message ? 'trade-feedback' : undefined}>
          {busy && (
            <p role="status">
              {operation === 'submit'
                ? t(
                    '正在校驗並提交訂單，請勿重複操作。',
                    'Checking and submitting your order. Please wait.',
                  )
                : operation === 'review'
                  ? t('正在核對價格、資金與交易規則…', 'Checking price, funds and market rules…')
                  : t('正在更新，請稍候…', 'Updating, please wait…')}
            </p>
          )}
          {message && (
            <p className="success" role="status">
              {message}
            </p>
          )}
        </div>

        <div className="sp-account-summary">
          <h3>
            {t('帳戶概覽', 'Account overview')} <small>{t('（測試網）', '(testnet)')}</small>
          </h3>
          <dl className="sp-account-values">
            <div>
              <dt>{t('目前市場持倉', 'Market position')}</dt>
              <dd>
                {dashboard?.clearing ? (position?.szi ?? '0') : '—'} {symbol}
              </dd>
            </div>
            <div>
              <dt>{t('入場價格', 'Entry price')}</dt>
              <dd>{position?.entryPx ?? '—'} USD</dd>
            </div>
          </dl>
          <p data-testid="trade-session">
            {ready
              ? t('會話可用至 ', 'Session ready until ') +
                new Date(session.expiresAt!).toLocaleTimeString('en-GB', { hour12: false })
              : t('尚無可用交易會話', 'No active trading session')}
          </p>

          {!ready && (
            <button className="sp-session-link" onClick={() => setAccountOpen(true)}>
              {connected
                ? t('啟用交易會話', 'Enable trading session')
                : t('查看連接方式', 'Connection options')}
            </button>
          )}
          {dashboard && (
            <p data-testid="trade-funds">
              {t('本站保守可用額：', 'Conservative available: ')}
              {dashboard.funding?.available ?? t('未知', 'Unknown')} USDC ·{' '}
              {t('數量小數位：', 'Size decimals: ')}
              {dashboard.market.szDecimals}
            </p>
          )}
          <button
            className="sp-refresh"
            disabled={!connected || busy || writeBusy}
            onClick={() =>
              void run(async () => {
                const s = service.current!;
                setPreview(null);
                await s.recoverAll();
                await refresh(s);
              })
            }
          >
            {t('更新帳戶 / 查詢恢復', 'Refresh account / recover')}
          </button>
          {dashboard && (
            <details className="sp-details">
              <summary>{t('資金來源與測試幣', 'Funds & test tokens')}</summary>
              {dashboard && (
                <div data-testid="test-funding">
                  {dashboard.funding && (
                    <p data-testid="funding-source">
                      {dashboard.funding.source === 'spot'
                        ? t(
                            '資金來源：Spot（Unified 統一帳戶），以總額扣除佔用作保守檢查。',
                            'Source: Spot (Unified account), using total minus hold for a conservative check.',
                          )
                        : t(
                            '資金來源：目前 DEX 可提取額（Standard 獨立帳戶）。',
                            'Source: current DEX withdrawable funds (Standard account).',
                          )}
                    </p>
                  )}
                  {dashboard.funding?.source === 'spot' && (
                    <p>
                      {t('Spot USDC 總額：', 'Spot USDC total: ')}
                      {dashboard.funding.total}
                      {' · '}
                      {t('佔用：', 'Hold: ')}
                      {dashboard.funding.hold}
                    </p>
                  )}
                  {dashboard.fundingError && (
                    <p className="notice">
                      {networkText(errors[dashboard.fundingError]?.[lang === 'zh' ? 0 : 1] ?? '')}
                    </p>
                  )}
                  {dashboard.funding && compareExact(dashboard.funding.available, '0') === 0 && (
                    <p className="notice">
                      {dashboard.funding.source === 'spot'
                        ? t(
                            'Spot 未佔用 USDC 為 0，暫未通過本站的新開倉資金條件。已有測試幣時，請先核對佔用情況；不必重複領取。',
                            'Unheld Spot USDC is zero, below this page’s requirement for new positions. If you already have test funds, check their holds; there is no need to claim again.',
                          )
                        : t(
                            '此 DEX 可提取額為 0，未通過本站的新開倉資金條件。這不代表你的主網沒有資金。若已有測試幣，請到官方測試網核對資金所在帳戶與佔用情況。',
                            'This DEX reports zero withdrawable funds, below this page’s requirement for new positions. This does not mean your mainnet balance is zero. If you already have test funds, check their account and margin usage on the official testnet.',
                          )}
                    </p>
                  )}
                  {!isMainnet && (
                    <>
                      <a
                        href="https://app.hyperliquid-testnet.xyz/drip"
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t('領取測試 USDC（官方水龍頭）', 'Get test USDC (official faucet)')}
                      </a>
                      <p>
                        {t(
                          '本頁只使用測試 USDC，與主網餘額分開。領取資格以官方頁面為準；領取後點「更新帳戶 / 查詢恢復」。',
                          'This page uses test USDC, separate from mainnet funds. Faucet eligibility is set by the official site. After claiming, click “Refresh account / recover”.',
                        )}
                      </p>
                    </>
                  )}
                </div>
              )}
            </details>
          )}
          {coin !== 'BTC' && (
            <details className="sp-details">
              <summary>{t('市場交易條件', 'Market conditions')}</summary>
              {
                <p className="notice">
                  {t(
                    '股票新開倉需通過雙邊報價、價格偏離、持倉上限、保證金模式與資金檢查；預覽及提交前均會重新核對。測試網報價可能與真實股票行情差異很大。',
                    'Stock opening requires two-sided quotes, price, open-interest, margin and funds checks at preview and submission. Testnet prices may differ greatly from real equities.',
                  )}
                  {dashboard?.market.marginConstraint === 'isolated_only' && (
                    <>
                      <br />
                      {t('此市場要求逐倉。', 'This market requires isolated margin.')}
                    </>
                  )}
                  {dashboard?.book?.book &&
                    (!dashboard.book.book.levels[0].length ||
                      !dashboard.book.book.levels[1].length) && (
                      <>
                        <br />
                        {t(
                          '目前缺少雙邊報價，暫停新開倉。',
                          'Two-sided quotes are currently missing. Opening is paused.',
                        )}
                      </>
                    )}
                </p>
              }
            </details>
          )}
          <p className="sp-funds-only">{t('僅使用測試 USDC。', 'Test USDC only.')}</p>
        </div>
      </aside>
      {feedback &&
        (inFlight(feedback.phase) ||
          now - feedback.updated < 4000 ||
          ['failed', 'rejected'].includes(feedback.phase)) && (
          <div
            className="sp-operation-toast"
            role="status"
            aria-live="polite"
            data-testid="operation-feedback"
            data-phase={feedback.phase}
          >
            <strong>
              {feedback.coin.replace('xyz:', '')} · {operationLabel(feedback)}
            </strong>
            {inFlight(feedback.phase) && now - feedback.started > 3000 && (
              <span>{t('仍在處理，可繼續瀏覽。', 'Still processing. You can keep browsing.')}</span>
            )}
            {feedback.error && (
              <span>
                {(errors[feedback.error]
                  ? networkText(errors[feedback.error]![lang === 'zh' ? 0 : 1])
                  : undefined) ?? t('請核對資料後再試。', 'Check your details before retrying.')}
              </span>
            )}
            {['confirming', 'canceled'].includes(feedback.phase) && !writeBusy && (
              <button
                onClick={() => {
                  selectRecord('history');
                }}
              >
                {t('查看狀態', 'View status')}
              </button>
            )}
            {['failed', 'rejected'].includes(feedback.phase) && feedback.kind === 'submit' && (
              <button
                onClick={() => {
                  if (feedback.coin !== coin) chooseMarket(feedback.coin as DisplayCoin);
                  edit(feedback.draft);
                  setOperations((rows) => rows.filter((r) => r.id !== feedback.id));
                  document.getElementById('ticket')?.focus();
                }}
              >
                {t('恢復這筆草稿', 'Restore this draft')}
              </button>
            )}
            {!inFlight(feedback.phase) && (
              <button
                aria-label={t('關閉操作提示', 'Dismiss operation notice')}
                onClick={() => patchOperation(feedback.id, { dismissed: true })}
              >
                {t('關閉', 'Dismiss')}
              </button>
            )}
          </div>
        )}
      <footer className="sp-statusbar">
        <button onClick={downloadDiagnostics}>{t('匯出診斷', 'Export diagnostics')}</button>
        <button
          className="sp-sound-toggle"
          aria-pressed={soundEnabled}
          aria-label={t('交易提示音', 'Trading sounds')}
          onClick={() => setSoundEnabled(sound.current?.toggle() ?? false)}
        >
          {soundEnabled ? t('提示音：開', 'Sound on') : t('提示音：關', 'Sound off')}
        </button>
        <a
          className="sp-chart-attribution"
          href="https://www.tradingview.com/"
          target="_blank"
          rel="noreferrer"
        >
          TradingView Lightweight Charts™
        </a>
        <span>{t('Hyperliquid 測試網', 'Hyperliquid testnet')}</span>
        <span
          data-testid="market-live"
          data-phase={market.chart.phase}
          data-reason={market.chart.health.reason}
        >
          {t('行情：', 'Market: ')}
          <b className={market.chart.phase === 'live' ? 'sp-positive' : ''}>
            {
              {
                live: 'LIVE',
                connecting: t('連接中', 'Connecting'),
                reconnecting: t('重連中', 'Reconnecting'),
                degraded: t('降級更新', 'Degraded'),
                paused: t('已暫停', 'Paused'),
                closed: t('未連接', 'Closed'),
              }[market.chart.phase]
            }
          </b>
        </span>
        {connected && live ? (
          <span data-testid="execution-live">
            {t('訂單同步：', 'Order sync: ')}
            <b className={syncLabel === 'LIVE' ? 'sp-positive' : ''}>{syncLabel}</b> ·{' '}
            {live.acknowledgements}/2{' '}
            <small>
              {live.lastSyncAt
                ? new Date(live.lastSyncAt).toLocaleTimeString('en-GB', { hour12: false })
                : '—'}
              {live.reason === 'RECOVERY_PENDING'
                ? t(' · 仍有待確認資料', ' · Recovery pending')
                : ''}
            </small>
          </span>
        ) : (
          <span>{t('錢包未連接 · 可瀏覽行情', 'Wallet disconnected · markets available')}</span>
        )}
        <a href={EXECUTION_PROFILE.officialUrl} target="_blank" rel="noreferrer">
          {t('官方測試網', 'Official testnet')} <ExternalLinkIcon aria-hidden="true" />
        </a>
      </footer>
      <Dialog.Root open={depthOpen && !wideDepth} onOpenChange={setDepthOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="sp-dialog-overlay" />
          <Dialog.Content
            className="sp-dialog sp-depth-drawer"
            data-sp-theme="deep-sea-blue"
            aria-describedby={undefined}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              depthButton.current?.focus();
            }}
          >
            <Dialog.Title className="sp-visually-hidden">
              {t('市場深度', 'Market depth')}
            </Dialog.Title>
            <DepthPanel
              snapshot={market.chart}
              language={lang}
              busy={busy}
              onClose={() => setDepthOpen(false)}
              onPrice={(price) => {
                edit({ price });
                setDepthOpen(false);
              }}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <WalletPanel
        open={accountOpen}
        onOpenChange={(open) => {
          if (!open && control.current?.getSnapshot().status === 'connecting')
            control.current.disconnect();
          setAccountOpen(open);
        }}
        wallet={wallet}
        busy={busy || writeBusy}
        ready={ready}
        pending={session.pending}
        expiresAt={session.expiresAt}
        language={lang}
        accountButton={accountButton}
        error={
          error
            ? ((errors[error] ? networkText(errors[error]![lang === 'zh' ? 0 : 1]) : undefined) ??
              t(
                '目前無法完成操作，請稍後重試。',
                'Unable to complete this action. Try again shortly.',
              ))
            : ''
        }
        onConnect={(id) => void run(() => connect(id))}
        onDisconnect={() => control.current?.disconnect()}
        onEnable={() =>
          void run(async () => {
            await service.current!.enableSession();
            setMessage(t('測試網交易會話已就緒。', 'Testnet trading session ready.'));
            setAccountOpen(false);
          })
        }
      />
      <Dialog.Root
        open={!!reviewDraft}
        onOpenChange={(open) => {
          if (!open) closeReview();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="sp-dialog-overlay" />
          <Dialog.Content
            className="sp-dialog"
            data-sp-theme="deep-sea-blue"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              previewButton.current?.focus();
            }}
          >
            <Dialog.Title>{t('確認測試網訂單', 'Review testnet order')}</Dialog.Title>
            <Dialog.Description>
              {t(
                '核對以下資料，確認後才會送出。',
                'Review the details. Your order is sent only after confirmation.',
              )}
            </Dialog.Description>
            <Dialog.Close
              className="sp-dialog-close"
              aria-label={t('關閉訂單預覽', 'Close order preview')}
            >
              <Cross2Icon aria-hidden="true" />
            </Dialog.Close>
            {reviewDraft && !preview && (
              <div
                className="draft-preview"
                data-testid="preview-loading"
                aria-busy={!reviewWait?.stopped}
              >
                <h3>
                  {reviewDraft.coin} ·{' '}
                  {reviewDraft.draft.side === 'buy' ? t('買入', 'Buy') : t('賣出', 'Sell')} · GTC
                </h3>
                <p>
                  {reviewDraft.draft.price} × {reviewDraft.draft.quantity}
                </p>
                <p role="status">
                  {reviewWait && reviewWait.until > now
                    ? t(
                        `請求較多，約 ${Math.max(1, Math.ceil((reviewWait.until - now) / 1000))} 秒後繼續核對。這筆訂單尚未送出。`,
                        `Requests are busy. Checking can resume in about ${Math.max(1, Math.ceil((reviewWait.until - now) / 1000))}s. This order has not been sent.`,
                      )
                    : reviewWait?.stopped
                      ? t(
                          '可以重新核對了，訂單尚未送出。',
                          'Ready to review again. This order has not been sent.',
                        )
                      : t('正在核對價格與可用資金…', 'Checking price and available funds…')}
                </p>
                {reviewWait?.stopped ? (
                  <button disabled={now < reviewWait.until} onClick={() => void reviewOrder()}>
                    {t('重新核對', 'Review again')}
                  </button>
                ) : (
                  <button disabled>{t('確認送出測試網訂單', 'Confirm testnet order')}</button>
                )}
                {reviewWait && (
                  <button onClick={closeReview}>{t('返回修改', 'Back to edit')}</button>
                )}
              </div>
            )}
            {preview && (
              <>
                <div className="draft-preview" data-testid="trade-preview">
                  <h3>
                    {preview.market.reference.key.coin} · {preview.draft.side} · GTC{' '}
                    {preview.draft.reduceOnly ? '· Reduce only' : ''}
                  </h3>
                  <p>
                    {preview.draft.price} × {preview.draft.quantity} = {preview.notional} USD
                  </p>
                  <p>
                    {t('目前設定：', 'Current settings: ')}
                    {preview.marginType === 'cross' ? t('全倉', 'Cross') : t('逐倉', 'Isolated')}
                    {' · '}
                    {preview.leverage}×{t('（沿用帳戶設定）', ' (existing account settings)')}
                  </p>
                  <p>
                    {t('交易所費用預留：', 'Exchange fee reserve: ')}
                    {preview.feeReserve} USDC · Builder 0
                  </p>
                  {preview.market.reference.key.dex === 'xyz' && (
                    <p className="muted">
                      {t(
                        '費用採保守上限，已計入 XYZ 費率倍率，未扣除成長模式等折扣；實際費用以成交為準。',
                        'Fee reserve includes the XYZ multiplier without growth or other discounts. Actual fees depend on execution.',
                      )}
                    </p>
                  )}
                  {preview.xyz && (
                    <div data-testid="xyz-checks">
                      <p>
                        {t(
                          'XYZ 公開檢查通過 · 標記價 / 預言機：',
                          'XYZ public checks passed · Mark / oracle: ',
                        )}
                        {preview.xyz.mark} / {preview.xyz.oracle}
                      </p>
                      <p>
                        {t('市場持倉上限 / DEX 總上限：', 'Market / DEX open-interest caps: ')}
                        {preview.xyz.coinCap} / {preview.xyz.dexCap} USD
                      </p>
                      <p className="muted">
                        {t(
                          '這些檢查不能保證交易所接受訂單；公開快照不提供預言機更新時間或獨立停牌狀態。若交易所拒單，會保留結果且不自動重送。',
                          'These checks do not guarantee exchange acceptance. Public snapshots provide no oracle update time or separate halt status. Exchange rejections are retained and never automatically resent.',
                        )}
                      </p>
                    </div>
                  )}
                  {!preview.draft.reduceOnly && (
                    <p>
                      {t(
                        '本站保守資金門檻（含費用）：',
                        'Conservative funds requirement (including fees): ',
                      )}
                      {preview.fundsRequired} USDC · {t('已核對可用額：', 'Verified funds: ')}
                      {preview.funds} USDC
                    </p>
                  )}
                  <p>
                    {t(
                      '限價跨過對手報價可能立即成交。最終保證金與成交由交易所判定。',
                      'A crossing limit may fill immediately. The exchange makes the final margin and execution decision.',
                    )}
                  </p>
                  <button
                    disabled={
                      busy ||
                      !ready ||
                      !!writeAccessIssue(wallet?.address ?? undefined) ||
                      now >= preview.expiresAt
                    }
                    onClick={() => void submitOrder(preview)}
                  >
                    {t('確認送出測試網訂單', 'Confirm testnet order')}
                  </button>
                  {now >= preview.expiresAt && (
                    <p>{t('預覽已到期，請重新預覽。', 'Preview expired. Review again.')}</p>
                  )}
                </div>

                {!ready && !isPreviewBuild && (
                  <button
                    onClick={() => {
                      closeReview();
                      setAccountOpen(true);
                    }}
                  >
                    {t('啟用交易會話', 'Enable trading session')}
                  </button>
                )}
                {isPreviewBuild && (
                  <p role="status">
                    {t(
                      '目前可核對主網訂單，尚未開放送出。',
                      'Review mainnet orders here. Sending is not enabled in this build.',
                    )}
                  </p>
                )}
                <Dialog.Close className="sp-preview-back">
                  {t('返回修改', 'Back to edit')}
                </Dialog.Close>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
