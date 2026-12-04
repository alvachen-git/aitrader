'use client';
import { translate } from '../copy';
import { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CheckIcon, ChevronDownIcon, Cross2Icon, MagnifyingGlassIcon } from '@radix-ui/react-icons';
import type { DisplayCoin } from '@stockperp/execution-client';

export function MarketSelector({
  coin,
  markets,
  disabled,
  language,
  onSelect,
  onOpenChange,
}: {
  coin: DisplayCoin;
  markets: { coin: DisplayCoin; price: string; change: string; trend: string }[];
  disabled: boolean;
  language: 'zh' | 'en';
  onSelect: (coin: DisplayCoin) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const t = (zh: string, en: string) => translate(language, zh, en);
  const visible = markets.filter((market) =>
    market.coin.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        onOpenChange(value);
        setQuery('');
      }}
    >
      <Dialog.Trigger asChild>
        <button className="sp-market-trigger" disabled={disabled} data-testid="market-selector">
          {coin.replace('xyz:', '')} {t('永續', 'Perpetual')}
          <ChevronDownIcon aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="sp-dialog-overlay" />
        <Dialog.Content
          className="sp-dialog sp-market-dialog"
          data-sp-theme="deep-sea-blue"
          lang={language === 'zh' ? 'zh-Hant' : 'en'}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            search.current?.focus();
          }}
        >
          <Dialog.Title>{t('選擇市場', 'Select market')}</Dialog.Title>
          <Dialog.Description className="sp-market-description">
            {t('永續合約 · 測試網', 'Perpetuals · Testnet')}
          </Dialog.Description>
          <Dialog.Close asChild>
            <button
              className="sp-dialog-close"
              aria-label={t('關閉市場選擇', 'Close market selector')}
            >
              <Cross2Icon aria-hidden="true" />
            </button>
          </Dialog.Close>
          <label className="sp-market-search">
            <MagnifyingGlassIcon aria-hidden="true" />
            <input
              ref={search}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t('搜尋市場', 'Search markets')}
              placeholder={t('搜尋市場', 'Search markets')}
              autoComplete="off"
            />
          </label>
          <div className="sp-market-columns" aria-hidden="true">
            <span>{t('市場', 'Market')}</span>
            <span>{t('標記價', 'Mark price')}</span>
            <span>24h</span>
          </div>
          <div className="sp-market-options">
            {visible.map((market) => (
              <button
                key={market.coin}
                data-market={market.coin}
                aria-pressed={market.coin === coin}
                disabled={disabled}
                onClick={() => {
                  onSelect(market.coin);
                  setOpen(false);
                  onOpenChange(false);
                  setQuery('');
                }}
              >
                <span className="sp-market-symbol">
                  <strong>{market.coin.replace('xyz:', '')}</strong>
                  <small>{market.coin}</small>
                </span>
                <span>{market.price}</span>
                <span className={market.trend}>{market.change}</span>
                {market.coin === coin && (
                  <CheckIcon className="sp-market-selected" aria-hidden="true" />
                )}
              </button>
            ))}
            {!visible.length && (
              <p className="sp-market-empty" role="status">
                {t('找不到符合的市場', 'No matching markets')}
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
