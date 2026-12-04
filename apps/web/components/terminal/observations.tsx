'use client';
import { useState } from 'react';
import {
  estimateDepth,
  estimateFunding,
  fundingRatePercent,
  type MarketRecord,
  type ObservationReason,
} from '@stockperp/domain';
import { fundingTerms, type TerminalSession } from '@stockperp/hyperliquid-adapter';
import { utc, type Language } from './copy';
type Quote = ReturnType<TerminalSession['getSnapshot']>['quote'];
const en = {
  depth: 'Depth observation',
  funding: 'Funding observation',
  readOnly: 'Estimate only',
  buy: 'Buy · asks',
  sell: 'Sell · bids',
  size: 'Hypothetical quantity',
  precision: 'Maximum decimals',
  enterSize: 'Enter a positive quantity to observe the current book.',
  complete: 'Visible depth covers this quantity',
  partial: 'Insufficient visible depth — no full-quantity VWAP',
  requested: 'Requested',
  covered: 'Covered',
  uncovered: 'Uncovered',
  coverage: 'Coverage',
  fullVwap: 'Full-quantity VWAP',
  coveredVwap: 'Covered-quantity VWAP',
  mid: 'Same-snapshot mid',
  offset: 'Covered VWAP vs mid · bp',
  notional: 'Covered notional · USD',
  depthNote:
    'Uses all received levels, including rows beyond the ten shown. A snapshot observation excludes fees and execution latency; it does not guarantee a fill. Sell prices below mid have a negative offset.',
  source: 'Book source time',
  context: 'Rate received',
  long: 'Long',
  short: 'Short',
  notionalInput: 'Oracle-based notional · USD',
  rate: 'Current rate · % / 1h',
  rawRate: 'Raw fraction',
  enterNotional: 'Enter a positive notional amount to estimate one hourly interval.',
  pay: 'Estimated payment',
  receive: 'Estimated receipt',
  zero: 'Zero at the current rate',
  fundingNote:
    'Assumes the position is held at settlement and the current rate and oracle-based notional remain unchanged. This is a USD-equivalent observation, not a settled charge or a forecast. Notional is position size × Oracle, not margin or account balance.',
  fundingRule:
    'Positive rate: longs pay shorts. Negative rate: shorts pay longs. No annualization or total trading-fee estimate.',
  mechanism: 'Funding mechanism',
  reset: 'Inputs reset when the market or its rules change.',
};
const zh: typeof en = {
  depth: '盤口深度觀察',
  funding: '資金費觀察',
  readOnly: '僅供估算',
  buy: '買入 · 賣盤',
  sell: '賣出 · 買盤',
  size: '擬觀察數量',
  precision: '最多小數位',
  enterSize: '輸入正數數量，觀察目前可見盤口。',
  complete: '可見深度覆蓋全部數量',
  partial: '可見深度不足，無法估算全部數量的均價',
  requested: '要求數量',
  covered: '已覆蓋數量',
  uncovered: '未覆蓋數量',
  coverage: '覆蓋比例',
  fullVwap: '全部數量 VWAP',
  coveredVwap: '已覆蓋部分 VWAP',
  mid: '同一快照中價',
  offset: '已覆蓋均價相對中價 · bp',
  notional: '已覆蓋名義額 · USD',
  depthNote:
    '使用收到的全部檔位，包含十檔顯示範圍以外的資料。僅觀察此快照，不含手續費與執行延遲，不保證成交。賣出均價低於中價時，偏移為負值。',
  source: '盤口來源時間',
  context: '費率接收時間',
  long: '多頭',
  short: '空頭',
  notionalInput: 'Oracle 口徑名義額 · USD',
  rate: '目前費率 · % / 1h',
  rawRate: '原始小數費率',
  enterNotional: '輸入正數名義額，估算一個小時週期的條件費用。',
  pay: '條件估算：支付',
  receive: '條件估算：收取',
  zero: '目前費率下為零',
  fundingNote:
    '假設結算時仍持有倉位，且目前費率與 Oracle 口徑名義額不變。這是 USD 等值觀察，不是實際扣款或預測。名義額是倉位數量 × Oracle，不是保證金或帳戶餘額。',
  fundingRule: '正費率：多付空；負費率：空付多。不年化，不估算總交易費用。',
  mechanism: '資金費機制',
  reset: '切換市場或合約規則更新時，輸入會清空。',
};
const errors: Record<Language, Record<ObservationReason, string>> = {
  en: {
    rules_unavailable: 'Quantity precision is unconfirmed.',
    invalid_size: 'Use a positive decimal quantity (no commas or exponent notation).',
    size_precision: 'Quantity exceeds the contract decimal limit; it has not been rounded.',
    no_book: 'Waiting for a valid book.',
    empty_book: 'Empty book; estimation is unavailable.',
    one_sided: 'One-sided book; no two-sided estimate is available.',
    invalid_book: 'Invalid book; estimation is unavailable.',
    stale_book: 'Book is stale; the previous estimate has been cleared.',
    syncing: 'Waiting for synchronized source data.',
    invalid_notional: 'Use a positive decimal notional (no commas or exponent notation).',
    missing_rate: 'Funding rate unavailable; missing is not zero.',
    period_unconfirmed: 'Funding period is unconfirmed; only the raw rate is shown.',
    stale_rate: 'Rate source is stale; the previous estimate has been cleared.',
  },
  'zh-TW': {
    rules_unavailable: '數量精度尚未確認。',
    invalid_size: '請輸入正數小數數量，不使用千分位或指數寫法。',
    size_precision: '超出合約數量小數位上限，未自動四捨五入。',
    no_book: '等候有效盤口。',
    empty_book: '盤口為空，暫停估算。',
    one_sided: '單邊盤口，無法進行雙邊基準估算。',
    invalid_book: '盤口無效，暫停估算。',
    stale_book: '盤口已陳舊，已清除先前估算。',
    syncing: '等候來源資料完成同步。',
    invalid_notional: '請輸入正數小數名義額，不使用千分位或指數寫法。',
    missing_rate: '資金費率缺失，不按零處理。',
    period_unconfirmed: '費率週期尚未確認，僅顯示原始費率。',
    stale_rate: '費率來源已陳舊，已清除先前估算。',
  },
};
export function Observations({
  market,
  quote,
  language,
}: {
  market: MarketRecord;
  quote: Quote;
  language: Language;
}) {
  const t = language === 'en' ? en : zh;
  const [side, setSide] = useState<'buy' | 'sell'>('buy'),
    [size, setSize] = useState('');
  const [position, setPosition] = useState<'long' | 'short'>('long'),
    [notional, setNotional] = useState('');
  const book = quote?.data?.book;
  const context = quote?.data?.markets.find((m) => m.identity.key.coin === market.key.coin);
  const terms = fundingTerms(market),
    rate = context?.context?.values.funding ?? null;
  const depth = estimateDepth({
    side,
    size,
    szDecimals: market.szDecimals,
    book: book?.data ? { bids: book.data.levels[0], asks: book.data.levels[1] } : null,
    fresh: book?.health === 'fresh',
    synced: book?.estimateEligible === true,
  });
  const funding = estimateFunding({
    position,
    notional,
    rate,
    periodHours: terms.periodHours,
    fresh: context?.health === 'fresh',
    synced:
      !!quote &&
      ['LIVE', 'SYNCING'].includes(quote.connection) &&
      !quote.pendingBaseline.length &&
      context?.clock.origin === 'ws',
  });
  return (
    <section className="terminal-observations" aria-label={t.readOnly}>
      <div className="terminal-observation" data-testid="depth-observation">
        <div className="terminal-panel-head">
          <h2>{t.depth}</h2>
          <span>{t.readOnly}</span>
        </div>
        <div className="terminal-tabs" role="group" aria-label={t.depth}>
          <button aria-pressed={side === 'buy'} onClick={() => setSide('buy')}>
            {t.buy}
          </button>
          <button aria-pressed={side === 'sell'} onClick={() => setSide('sell')}>
            {t.sell}
          </button>
        </div>
        <label className="terminal-observation-input">
          {t.size} · {market.symbol}
          <input
            data-testid="observation-size"
            inputMode="decimal"
            autoComplete="off"
            maxLength={64}
            value={size}
            placeholder="0.00"
            onChange={(e) => setSize(e.target.value.trim())}
          />
        </label>
        <p className="terminal-muted">
          {t.precision}: {market.szDecimals ?? '—'} · {t.reset}
        </p>
        {!size ? (
          <p className="terminal-muted">{t.enterSize}</p>
        ) : depth.status === 'unavailable' ? (
          <p className="terminal-warning" role="status">
            {errors[language][depth.reason]}
          </p>
        ) : (
          <>
            <p
              className={depth.status === 'partial' ? 'terminal-warning' : 'terminal-muted'}
              role="status"
            >
              {depth.status === 'partial' ? t.partial : t.complete}
            </p>
            <dl className="terminal-estimate-values" data-testid="depth-result">
              {(
                [
                  ['requested', t.requested, depth.requested],
                  ['covered', t.covered, depth.covered],
                  ['uncovered', t.uncovered, depth.uncovered],
                  ['coverage', t.coverage, depth.coveragePercent + '%'],
                  ['full-vwap', t.fullVwap, depth.fullVwap === null ? '—' : '≈ ' + depth.fullVwap],
                  ['covered-vwap', t.coveredVwap, '≈ ' + depth.coveredVwap],
                  ['mid', t.mid, depth.mid],
                  ['offset', t.offset, '≈ ' + depth.offsetBps],
                  ['notional', t.notional, depth.notional],
                ] as const
              ).map(([id, label, value]) => (
                <div key={id}>
                  <dt>{label}</dt>
                  <dd data-testid={'depth-' + id}>{value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
        <p className="terminal-source">
          {t.source}: {utc(book?.clock.sourceEventAtMs)} UTC
        </p>
        <p className="terminal-muted">{t.depthNote}</p>
      </div>
      <div className="terminal-observation" data-testid="funding-observation">
        <div className="terminal-panel-head">
          <h2>{t.funding}</h2>
          <span>{t.readOnly}</span>
        </div>
        <div className="terminal-tabs" role="group" aria-label={t.funding}>
          <button aria-pressed={position === 'long'} onClick={() => setPosition('long')}>
            {t.long}
          </button>
          <button aria-pressed={position === 'short'} onClick={() => setPosition('short')}>
            {t.short}
          </button>
        </div>
        <label className="terminal-observation-input">
          {t.notionalInput}
          <input
            data-testid="observation-notional"
            inputMode="decimal"
            autoComplete="off"
            maxLength={64}
            value={notional}
            placeholder="10000"
            onChange={(e) => setNotional(e.target.value.trim())}
          />
        </label>
        <dl className="terminal-estimate-values">
          <div>
            <dt>{terms.periodHours === 1 ? t.rate : t.rawRate}</dt>
            <dd data-testid="funding-rate">
              {terms.periodHours === 1 ? (fundingRatePercent(rate) ?? '—') : (rate ?? '—')}
            </dd>
          </div>
          <div>
            <dt>{t.rawRate}</dt>
            <dd>{rate ?? '—'}</dd>
          </div>
        </dl>
        {!notional ? (
          <p className="terminal-muted">{t.enterNotional}</p>
        ) : funding.status === 'unavailable' ? (
          <p className="terminal-warning" role="status">
            {errors[language][funding.reason]}
          </p>
        ) : (
          <p className="terminal-funding-result" data-testid="funding-result">
            <span>{t[funding.direction]}</span>
            <strong data-testid="funding-amount">{funding.amount} USD</strong>
            <small>1h</small>
          </p>
        )}
        <p className="terminal-source">
          {t.context}: {utc(context?.clock.receivedAtMs)} UTC
        </p>
        <p className="terminal-muted">{t.fundingNote}</p>
        <p className="terminal-muted">
          {t.fundingRule}{' '}
          <a href={terms.source} target="_blank" rel="noreferrer">
            {t.mechanism} ↗
          </a>
        </p>
      </div>
    </section>
  );
}
