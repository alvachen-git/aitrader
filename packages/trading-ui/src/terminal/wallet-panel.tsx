'use client';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { writeAccessIssue } from '@stockperp/execution-domain';
import { isPreviewBuild } from '../copy';
import { translate } from '../copy';
import Image from 'next/image';
import './wallet-panel.css';
import * as Dialog from '@radix-ui/react-dialog';
import { useRef, useState, type RefObject } from 'react';
import {
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  Cross2Icon,
  CardStackIcon,
  ReloadIcon,
} from '@radix-ui/react-icons';
import type { WalletChoice, WalletController } from '@stockperp/execution-client/wallet/controller';

type Snapshot = ReturnType<WalletController['getSnapshot']>;
type Props = {
  open: boolean;
  onOpenChange(open: boolean): void;
  wallet: Snapshot | null;
  busy: boolean;
  ready: boolean;
  pending: boolean;
  expiresAt: number | null;
  language: 'zh' | 'en';
  error: string;
  accountButton: RefObject<HTMLButtonElement | null>;
  onConnect(id: string): void;
  onDisconnect(): void;
  onEnable(): void;
};
export function walletPresentation(w: WalletChoice, language: 'zh' | 'en') {
  const identity = `${w.rdns} ${w.name}`.toLowerCase();
  if (w.id === 'binance-qr')
    return {
      name: 'Binance App',
      icon: '/wallets/binance.svg',
      detail: language === 'zh' ? '手機掃碼' : 'Scan with your phone',
    };
  if (identity.includes('binance'))
    return { name: 'Binance Wallet', icon: '/wallets/binance.svg', detail: '' };
  if (identity.includes('metamask'))
    return { name: 'MetaMask', icon: '/wallets/metamask.svg', detail: '' };
  if (identity.includes('rabby')) return { name: 'Rabby', icon: w.icon, detail: '' };
  return { name: w.name.replace(/\s*\(legacy\)$/, ''), icon: w.icon, detail: '' };
}
function WalletIcon({ icon }: { icon: string | undefined }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="sp-wallet-logo">
      {icon && !failed ? (
        <Image
          src={icon}
          alt=""
          width={32}
          height={32}
          unoptimized
          onError={() => setFailed(true)}
        />
      ) : (
        <CardStackIcon aria-hidden="true" />
      )}
    </span>
  );
}
const connectionErrors: Record<string, [string, string]> = {
  CONNECTION_CANCELLED: [
    '已取消連接，可重新選擇錢包。',
    'Connection canceled. Choose a wallet to try again.',
  ],
  CONNECTION_REJECTED: [
    '連接未獲同意，請重新選擇錢包。',
    'Connection declined. Select a wallet to try again.',
  ],
  WALLET_REQUEST_PENDING: [
    '請先處理錢包中等待確認的請求。',
    'Please respond to the pending request in your wallet.',
  ],
  WALLET_TIMEOUT: [
    '錢包尚未回應，請解鎖後重試。',
    'Wallet did not respond. Unlock it and try again.',
  ],
};
export function WalletPanel({
  open,
  onOpenChange,
  wallet,
  busy,
  ready,
  pending,
  expiresAt,
  language,
  error,
  accountButton,
  onConnect,
  onDisconnect,
  onEnable,
}: Props) {
  const t = (zh: string, en: string) => translate(language, zh, en);
  const content = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const connected = wallet?.status === 'connected';
  const connecting = wallet?.status === 'connecting';
  const active = wallet?.choices.find((w) => w.id === wallet.providerId);
  const activeView = active ? walletPresentation(active, language) : null;
  const choices = [...(wallet?.choices ?? [])].sort((a, b) => {
    const score = (w: WalletChoice) =>
      w.id === 'binance-qr'
        ? 10
        : /binance/i.test(w.name + w.rdns)
          ? 0
          : /metamask/i.test(w.name + w.rdns)
            ? 1
            : 2;
    return score(a) - score(b);
  });
  const connectionError = wallet?.error
    ? (connectionErrors[wallet.error]?.[language === 'zh' ? 0 : 1] ??
      t('暫時無法連接錢包，請解鎖後重試。', 'Unable to connect. Unlock your wallet and try again.'))
    : '';
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="sp-dialog-overlay" />
        <Dialog.Content
          ref={content}
          className="sp-dialog sp-account-dialog"
          data-sp-theme="deep-sea-blue"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            content.current
              ?.querySelector<HTMLElement>('[data-wallet-primary]:not(:disabled)')
              ?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            setCopied(false);
            accountButton.current?.focus();
          }}
        >
          <Dialog.Title>
            {connected ? t('我的錢包', 'Your wallet') : t('連接錢包', 'Connect wallet')}
          </Dialog.Title>
          <Dialog.Description className="sp-wallet-intro">
            {connected
              ? t('Hyperliquid 測試網', 'Hyperliquid testnet')
              : t('選擇你的連接方式', 'Choose how to connect')}
          </Dialog.Description>
          <Dialog.Close
            className="sp-dialog-close"
            aria-label={t('關閉帳戶面板', 'Close account panel')}
          >
            <Cross2Icon aria-hidden="true" />
          </Dialog.Close>
          {!connected ? (
            <>
              <div className="sp-wallet-list" aria-label={t('可用錢包', 'Available wallets')}>
                {choices.map((w) => {
                  const view = walletPresentation(w, language);
                  const waiting = connecting && w.id === wallet.providerId;
                  return (
                    <button
                      key={w.id}
                      data-testid={`wallet-option-${w.id}`}
                      data-wallet-primary
                      disabled={busy || connecting}
                      className="sp-wallet-option"
                      onClick={() => onConnect(w.id)}
                    >
                      <WalletIcon icon={view.icon} />
                      <span className="sp-wallet-option-label">
                        <strong>{view.name}</strong>
                        {view.detail && <small>{view.detail}</small>}
                      </span>
                      {waiting ? (
                        <ReloadIcon className="sp-wallet-spinner" aria-hidden="true" />
                      ) : (
                        <ArrowRightIcon className="sp-wallet-arrow" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
              {connecting ? (
                <div className="sp-wallet-wait" role="status">
                  <p>
                    {t('請在 ', 'Confirm in ')}
                    {activeView?.name ?? t('錢包', 'your wallet')}
                    {t(' 中確認連接', '')}
                  </p>
                  <button className="sp-wallet-text-button" onClick={onDisconnect}>
                    {t('取消連接', 'Cancel connection')}
                  </button>
                </div>
              ) : (
                <p className="sp-wallet-footnote">
                  {choices.some((w) => w.discovery !== 'remote')
                    ? t('連接錢包不會發起交易。', 'Connecting will not place a trade.')
                    : t(
                        '未偵測到瀏覽器錢包，可用手機掃碼連接。',
                        'No browser wallet detected. Connect with your phone.',
                      )}
                </p>
              )}
            </>
          ) : (
            <>
              <div className="sp-wallet-identity" data-testid="trade-wallet">
                <WalletIcon icon={activeView?.icon} />
                <div>
                  <strong>{activeView?.name ?? t('已連接錢包', 'Connected wallet')}</strong>
                  <span title={wallet.address ?? undefined}>
                    {wallet.address?.slice(0, 6)}…{wallet.address?.slice(-4)}{' '}
                    <small>{t('已連接', 'Connected')}</small>
                  </span>
                </div>
                <button
                  className="sp-wallet-copy"
                  aria-label={t('複製地址', 'Copy address')}
                  onClick={() => {
                    if (wallet.address)
                      void navigator.clipboard
                        .writeText(wallet.address)
                        .then(() => setCopied(true))
                        .catch(() => setCopied(false));
                  }}
                >
                  {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                </button>
              </div>
              <div className="sp-wallet-enable">
                {isPreviewBuild && (
                  <p>
                    {t(
                      '可以查看帳戶與預覽訂單，本版不會請求交易授權。',
                      'View your account and preview orders. This build does not request trading authorization.',
                    )}
                  </p>
                )}
                <h3>
                  {isPreviewBuild
                    ? t('主網預覽', 'Mainnet preview')
                    : ready
                      ? t('交易已啟用', 'Trading enabled')
                      : pending
                        ? t('確認授權狀態', 'Check authorization')
                        : t('開始測試網交易', 'Start trading on testnet')}
                </h3>
                <p>
                  {isPreviewBuild
                    ? t(
                        '可查看行情、帳戶及核對訂單。',
                        'View markets, account details and order previews.',
                      )
                    : ready
                      ? t('有效至 ', 'Active until ') +
                        new Date(expiresAt!).toLocaleTimeString('en-GB', { hour12: false })
                      : pending
                        ? t(
                            '上次授權結果待確認，查詢不會重複發起授權。',
                            'The previous authorization is unconfirmed. Checking will not request another approval.',
                          )
                        : t(
                            '允許此頁在 30 分鐘內提交測試網交易，每筆訂單仍需你確認。',
                            'Allow this page to trade on testnet for 30 minutes. You still confirm each order.',
                          )}
                </p>
                {ready ? (
                  <button
                    className="sp-wallet-primary"
                    data-wallet-primary
                    onClick={() => onOpenChange(false)}
                  >
                    {t('返回交易', 'Back to trading')}
                  </button>
                ) : (
                  <button
                    className="sp-wallet-primary"
                    data-wallet-primary
                    disabled={busy || !!writeAccessIssue(wallet?.address ?? undefined)}
                    onClick={onEnable}
                  >
                    {isPreviewBuild
                      ? t('主網預覽 · 交易未啟用', 'Mainnet preview · Trading disabled')
                      : busy
                        ? t('正在啟用，請稍候…', 'Enabling trading…')
                        : pending
                          ? t('查詢會話授權', 'Check session authorization')
                          : t('啟用測試網交易', 'Enable testnet trading')}
                  </button>
                )}
                {!isPreviewBuild &&
                  !ready &&
                  writeAccessIssue(wallet?.address ?? undefined) ===
                    'MAINNET_ACCOUNT_NOT_APPROVED' && (
                    <p>
                      {t(
                        '此帳戶尚未開放交易，可先查看帳戶。',
                        'Trading is not enabled for this account. You can view account details.',
                      )}
                    </p>
                  )}
                {!ready && (
                  <button className="sp-wallet-secondary" onClick={() => onOpenChange(false)}>
                    {t('先查看帳戶', 'View account first')}
                  </button>
                )}
              </div>
              <details className="sp-wallet-details">
                <summary>{t('授權詳情', 'Authorization details')}</summary>
                <p>
                  {t(
                    '僅限測試網，不是轉帳授權。本站每單上限 100 測試 USD。',
                    'Testnet only, not a transfer approval. This app limits each order to 100 test USD.',
                  )}
                </p>
                <p>
                  {t(
                    '錢包將顯示 HyperliquidSignTransaction / ApproveAgent，Testnet，名稱 StockPerpTest。授權範圍不限 BTC；100 USD 限額由本站執行。',
                    'Your wallet shows HyperliquidSignTransaction / ApproveAgent, Testnet, named StockPerpTest. Authorization is not BTC-specific; this app enforces the 100 USD limit.',
                  )}
                </p>
                <p>
                  {t(
                    '密鑰只保存在目前頁面。刷新、斷開或到期後需重新啟用；交易所授權最多保留 30 分鐘。重新啟用會替換同名授權，其他分頁可能失效。',
                    'The key stays in this page only. Refreshing, disconnecting or expiry requires re-enabling. Exchange authorization lasts up to 30 minutes. Re-enabling replaces the named authorization and may invalidate other tabs.',
                  )}
                </p>
                <a href={EXECUTION_PROFILE.officialUrl + 'API'} target="_blank" rel="noreferrer">
                  {t('在官方測試網管理授權', 'Manage authorizations on the official testnet')}
                </a>
              </details>
              <button className="sp-wallet-disconnect" disabled={busy} onClick={onDisconnect}>
                {t('斷開連接', 'Disconnect')}
              </button>
            </>
          )}
          {(connectionError || error) && (
            <p className="sp-wallet-error" role="alert" data-testid="trade-error">
              {connectionError || error}
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
