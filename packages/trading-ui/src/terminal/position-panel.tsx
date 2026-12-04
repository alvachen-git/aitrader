'use client';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { translate } from '../copy';
import { useState } from 'react';
import { reductionQuantity, reductionIssue, type DraftInput } from '@stockperp/execution-domain';
import type { ExecutionTrading } from '@stockperp/execution-client';
type Position = NonNullable<
  Awaited<ReturnType<ExecutionTrading['dashboard']>>['clearing']
>['assetPositions'][number]['position'];
export function PositionPanel({
  position,
  decimals,
  mark,
  price,
  checkedAt,
  language,
  busy,
  onPrepare,
}: {
  position: Position;
  decimals: number;
  mark: string | null;
  price: string | null;
  checkedAt: number;
  language: 'zh' | 'en';
  busy: boolean;
  onPrepare(patch: Partial<DraftInput>): void;
}) {
  const t = (zh: string, en: string) => translate(language, zh, en);
  const [quantity, setQuantity] = useState(position.szi.replace(/^-/, ''));
  const issue = reductionIssue(position.szi, quantity, decimals, price ?? mark);
  const reasons = {
    quantity: t('請填入有效數量', 'Enter a valid size'),
    precision: t('數量小數位超出規則', 'Size exceeds market precision'),
    exceeds: t('數量超過目前持倉', 'Size exceeds the position'),
    minimum: t(
      '小於 10 USD 的尾倉請在官方測試網處理',
      'Manage residuals below 10 USD on the official testnet',
    ),
    maximum: t(
      '每單上限 100 USD，請減少數量並分次處理',
      'Maximum 100 USD per order. Reduce the size and manage in separate orders',
    ),
  };
  const pnl = position.unrealizedPnl;
  return (
    <div className="sp-position-panel">
      <div className="sp-position-title">
        <strong data-testid="trade-position">
          {position.coin} · {position.szi} · {t('入場價', 'Entry')} {position.entryPx ?? '—'}
        </strong>
        <span className={position.szi.startsWith('-') ? 'sp-negative' : 'sp-positive'}>
          {position.szi.startsWith('-') ? t('空倉', 'Short') : t('多倉', 'Long')}
        </span>
      </div>
      <dl className="sp-position-metrics">
        <div>
          <dt>{t('標記價', 'Mark price')}</dt>
          <dd>{mark ?? '—'} USD</dd>
        </div>
        <div>
          <dt>{t('未實現盈虧', 'Unrealized P&L')}</dt>
          <dd className={pnl == null ? '' : pnl.startsWith('-') ? 'sp-negative' : 'sp-positive'}>
            {pnl ?? '—'} USD
          </dd>
        </div>
        <div>
          <dt>{t('保證金模式', 'Margin mode')}</dt>
          <dd>
            {position.leverage.type === 'cross' ? t('全倉', 'Cross') : t('逐倉', 'Isolated')} ·{' '}
            {position.leverage.value}×
          </dd>
        </div>
        <div>
          <dt>{t('已用保證金', 'Margin used')}</dt>
          <dd>{position.marginUsed ?? '—'} USD</dd>
        </div>
        <div>
          <dt>{t('預估強平價', 'Est. liquidation price')}</dt>
          <dd>{position.liquidationPx ?? '—'} USD</dd>
        </div>
      </dl>
      <p className="sp-position-note">
        {t('盈虧與保證金核對於 ', 'P&L and margin checked at ')}
        {new Date(checkedAt).toLocaleTimeString('en-GB', { hour12: false })} ·{' '}
        {t('— 表示未提供可靠資料', '— means no verified value')}
      </p>
      <div className="sp-reduction-controls">
        <label>
          {t('減倉數量', 'Reduction size')}
          <input
            type="text"
            aria-label="Reduction size"
            aria-invalid={!!issue}
            aria-describedby={issue ? 'reduction-issue' : undefined}
            inputMode="decimal"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            disabled={busy}
          />
        </label>
        <div
          className="sp-reduction-percent"
          role="group"
          aria-label={t('減倉比例', 'Reduction percentage')}
        >
          {([25, 50, 75, 100] as const).map((p) => (
            <button
              key={p}
              disabled={busy}
              onClick={() => setQuantity(reductionQuantity(position.szi, p, decimals))}
            >
              {p}%
            </button>
          ))}
        </div>
        <button
          className="sp-reduce-prepare"
          disabled={busy || !!issue}
          aria-label={t('填入減倉草稿', 'Prepare reduction')}
          onClick={() =>
            onPrepare({
              reduceOnly: true,
              side: position.szi.startsWith('-') ? 'buy' : 'sell',
              quantity,
            })
          }
        >
          {t('減少倉位', 'Reduce position')}
        </button>
      </div>
      {issue && (
        <p id="reduction-issue" role="status" className="sp-depth-warning">
          {reasons[issue]}
          {issue === 'minimum' && (
            <>
              {' '}
              ·{' '}
              <a href={EXECUTION_PROFILE.officialUrl} target="_blank" rel="noreferrer">
                {t('官方測試網', 'Official testnet')}
              </a>
            </>
          )}
        </p>
      )}
      <p className="sp-position-note">
        {t(
          '使用限價僅減倉委託；100% 仍需成交後才完成平倉。',
          'Limit reduce-only order. Selecting 100% does not close a position until filled.',
        )}
      </p>
    </div>
  );
}
