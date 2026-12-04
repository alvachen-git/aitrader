'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  beginDraftValidation,
  createDraftState,
  editDraft,
  finishDraftValidation,
  parsePreviewContext,
  quantityStep,
  syncDraftState,
  testnetCacheKey,
  type DraftIssue,
  type DraftInput,
} from '@stockperp/execution-domain';
import type { TestnetMarket, TestnetPublicReader } from '@stockperp/execution-client';

type BookSnapshot = Awaited<ReturnType<TestnetPublicReader['readBook']>>;
const messages: Record<string, string> = {
  INVALID_CLOCK: '本機時間無效，請重新核對資料。',
  INVALID_CONTEXT: '資料上下文無法核對。',
  INVALID_DRAFT: '草稿格式無效。',
  INVALID_PRICE: '價格須為正十進制數字，不接受科學記號。',
  INVALID_QUANTITY: '數量須為正十進制數字，不接受科學記號。',
  PRICE_DECIMALS: '價格超過允許小數位：',
  PRICE_SIGNIFICANT_FIGURES: '非整數價格最多 5 位有效數字。',
  QUANTITY_DECIMALS: '數量超過允許小數位：',
  QUANTITY_BELOW_STEP: '數量小於最小步長：',
  NOTIONAL_TOO_LARGE: '名義額超出本地預覽處理範圍。',
  MIN_NOTIONAL: '普通委託名義額至少為 10 USD。',
  REDUCE_MIN_NOTIONAL_UNVERIFIED: '減倉名義額低於 10 USD；小額減倉例外尚未核實，不能據此放行。',
  METADATA_STALE_OR_FUTURE: '市場資料已陳舊或時間異常，請重新核對市場。',
  MARKET_DELISTED: '此市場已下架。',
  UNKNOWN_MARKET_MARGIN_MODE: '市場保證金模式未知或資料互相衝突。',
  STRICT_ISOLATED_UNVERIFIED: 'strictIsolated 規則待專項核對。',
  OPENING_HALTED: '此市場暫停開倉。',
  OPENING_STATUS_UNVERIFIED: '開倉許可與市場限制尚未核對；有報價不代表可開倉。',
  BOOK_CONTEXT_MISMATCH: '委託簿不屬於當前市場版本。',
  BOOK_UNAVAILABLE: '尚無可核對委託簿。',
  BOOK_STALE_OR_FUTURE: '委託簿已陳舊或時間異常，請更新快照。',
  CROSSED_BOOK: '委託簿價格交叉，暫不可用。',
  BOOK_EMPTY: '空委託簿，無法核對成交報價。',
  BOOK_ONE_SIDED: '單邊委託簿，無法核對雙邊報價。',
  ACCOUNT_NOT_CONNECTED: '尚未連接測試網帳戶。本階段不提供錢包連接。',
  ACCOUNT_DATA_UNVERIFIED: '帳戶模式與可用保證金尚未核對。',
  POSITION_UNVERIFIED: '尚未核對持倉方向與可減數量，減倉不能放行。',
  ISOLATED_ACCOUNT_REQUIRED: '此市場需要逐倉帳戶設定，尚未確認符合。',
  ACCOUNT_CONTEXT_MISMATCH: '帳戶資料與當前錢包或市場版本不符。',
  ACCOUNT_STALE_OR_FUTURE: '帳戶資料已陳舊或時間異常。',
  ACCOUNT_MODE_UNVERIFIED: '此帳戶模式尚未驗證。',
  ACCOUNT_MARGIN_MODE_UNVERIFIED: '帳戶保證金模式尚未核對。',
  LEVERAGE_UNVERIFIED: '當前槓桿尚未核對。',
  LEVERAGE_EXCEEDS_METADATA_LIMIT: '當前槓桿超過市場元資料上限。',
  NO_POSITION_TO_REDUCE: '當前沒有可減持倉。',
  REDUCE_WRONG_SIDE: '減倉方向必須與已有持倉相反。',
  REDUCE_EXCEEDS_POSITION: '減倉數量超過已核對持倉：',
  RISK_AND_FEES_UNVERIFIED: '保證金、風險檔位與交易所費用尚未核對；未估算清算價。',
};
function Issues({ title, issues }: { title: string; issues: readonly DraftIssue[] }) {
  if (!issues.length) return null;
  return (
    <div className="draft-issues">
      <h3>{title}</h3>
      <ul>
        {issues.map((issue, index) => (
          <li key={issue.code + index} data-code={issue.code}>
            {messages[issue.code] ?? issue.code}
            {issue.detail && issue.code !== 'MIN_NOTIONAL' ? ` ${issue.detail}` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DraftEditor({
  market,
  metadataReceivedAtMs,
  snapshot,
  generation,
  now,
}: {
  market: TestnetMarket;
  metadataReceivedAtMs: number;
  snapshot: BookSnapshot | null;
  generation: number;
  now: number;
}) {
  const context = useMemo(() => {
    const book = snapshot?.key === testnetCacheKey(market.reference) ? snapshot.book : null;
    return parsePreviewContext({
      scope: { network: 'testnet', walletId: null, account: null },
      market: {
        reference: market.reference,
        szDecimals: market.szDecimals,
        maxLeverage: market.maxLeverage,
        marginConstraint: market.marginConstraint,
        isDelisted: market.isDelisted,
        collateral: market.collateral.tokenId,
      },
      metadataReceivedAtMs,
      generation,
      book:
        book && snapshot
          ? {
              reference: market.reference,
              receivedAtMs: snapshot.receivedAtMs,
              sourceAtMs: book.time,
              bid: book.levels[0][0]?.px ?? null,
              ask: book.levels[1][0]?.px ?? null,
            }
          : null,
      account: null,
      openingStatus: 'unknown',
    });
  }, [market, metadataReceivedAtMs, snapshot, generation]);
  const [state, setState] = useState(() => createDraftState(context, 0));
  // Derive the visible state immediately; an effect cannot leave a stale preview on screen for a frame.
  const visible = syncDraftState(state, context, Date.now());
  useEffect(() => {
    setState((current) => syncDraftState(current, context, Date.now()));
  }, [context, now]);
  function edit(patch: Partial<DraftInput>) {
    setState((current) => editDraft(syncDraftState(current, context, Date.now()), patch));
  }
  function preview() {
    setState((current) => {
      const pending = beginDraftValidation(current, context, Date.now());
      return finishDraftValidation(pending, pending.job!, context, Date.now());
    });
  }
  const result = visible.result,
    value = result?.preview;
  const phase = {
    draft: '草稿',
    validating: '校驗中',
    invalid: '校驗未通過',
    preview: '規則預覽 · 尚有待核對項',
    invalidated: '預覽已失效，請重新校驗',
  }[visible.phase];
  return (
    <section className="draft-section" aria-label="訂單草稿">
      <div className="section-heading">
        <h2>訂單草稿</h2>
        <span className="muted">GTC 限價 · 僅本地預覽</span>
      </div>
      <p className="muted">輸入價格與合約基礎數量，核對精度和名義額。此預覽不代表可提交委託。</p>
      <p className="muted">
        價格小數位最多 {6 - market.szDecimals} 位（非整數最多 5 位有效數字）；數量步長{' '}
        {quantityStep(market.szDecimals)}。不自動捨入。
      </p>
      <div className="draft-fields">
        <label>
          方向
          <select
            aria-label="草稿方向"
            value={visible.input.side}
            onChange={(event) => edit({ side: event.target.value as DraftInput['side'] })}
          >
            <option value="buy">買入</option>
            <option value="sell">賣出</option>
          </select>
        </label>
        <label>
          限價
          <input
            aria-label="限價"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            maxLength={256}
            placeholder="例如 100"
            value={visible.input.price}
            onChange={(event) => edit({ price: event.target.value })}
          />
        </label>
        <label>
          數量
          <input
            aria-label="草稿數量"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            maxLength={256}
            placeholder="合約基礎數量"
            value={visible.input.quantity}
            onChange={(event) => edit({ quantity: event.target.value })}
          />
        </label>
      </div>
      <label className="reduce-option">
        <input
          type="checkbox"
          checked={visible.input.reduceOnly}
          onChange={(event) => edit({ reduceOnly: event.target.checked })}
        />
        僅減倉（Reduce-only）
      </label>
      <div className="toolbar">
        <button onClick={preview}>校驗並預覽</button>
        <span role="status" data-testid="draft-phase" data-phase={visible.phase}>
          {phase}
        </span>
      </div>
      {visible.phase === 'invalidated' && (
        <p className="notice" data-testid="preview-invalidated">
          {visible.invalidation === 'IDENTITY_CHANGED'
            ? '市場或帳戶已改變，舊草稿已清空。'
            : visible.invalidation === 'PREVIEW_EXPIRED'
              ? '資料或預覽已到期。請更新所需資料，再重新校驗。'
              : '資料、規則或時間已改變，舊預覽已撤銷。'}
        </p>
      )}
      {result && (
        <>
          <Issues title="需要修正" issues={result.errors} />
          {value && (
            <div className="draft-preview" data-testid="draft-preview">
              <h3>
                {market.reference.key.coin} · {value.side === 'buy' ? '買入' : '賣出'} ·{' '}
                {value.reduceOnly ? '僅減倉' : '普通委託'}
              </h3>
              <dl className="metrics">
                <div>
                  <dt>規範化價格</dt>
                  <dd data-testid="preview-price">{value.price}</dd>
                </div>
                <div>
                  <dt>規範化數量</dt>
                  <dd data-testid="preview-quantity">{value.quantity}</dd>
                </div>
                <div>
                  <dt>限價 × 數量（USD）</dt>
                  <dd data-testid="preview-notional">{value.notional}</dd>
                </div>
                <div>
                  <dt>附加 Builder 費</dt>
                  <dd>0</dd>
                </div>
              </dl>
              <p>
                {value.crossing === 'crosses'
                  ? '限價跨越對手方報價，可能立即成交；不保證全部成交。'
                  : value.crossing === 'rests'
                    ? '以當前報價判斷，限價未跨越對手方；行情變動後結果可能不同。'
                    : '無可靠對手方報價，不推測成交方式。'}
              </p>
              <p className="muted">
                有效至 {new Date(value.expiresAtMs).toLocaleTimeString('zh-TW')}
                ；修改草稿或更新資料後需重新校驗。交易所費用未核對。
              </p>
            </div>
          )}
          <Issues
            title={visible.input.reduceOnly ? '減倉行情提示（不替代持倉核對）' : '行情提示'}
            issues={result.warnings}
          />
          <Issues title="提交前仍待核對" issues={result.pending} />
        </>
      )}
      <p className="muted">草稿只存於本頁記憶體，重新整理會清空。本階段沒有簽名或提交入口。</p>
    </section>
  );
}
