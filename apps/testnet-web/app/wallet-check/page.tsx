'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { WalletController } from '@stockperp/execution-client/wallet/controller';
import { BinanceQrProvider, BINANCE_QR_ID } from '@stockperp/execution-client/wallet/binance-qr';
import { ExecutionSigner, type SigningState } from '@stockperp/execution-client/wallet/signer';

const explanations: Record<string, string> = {
  SIGNATURE_REJECTED: '你已在錢包拒絕簽名，沒有提交任何交易。',
  SIGNATURE_CANCELLED: '本站已取消等待。請同時關閉錢包彈窗；晚到的簽名會被丟棄。',
  SIGNING_CONTEXT_CHANGED: '錢包、帳戶或網路已改變，原檢查已失效，請重新檢查。',
  ACCOUNT_CHANGED: '錢包回報的帳戶已改變，請重新連接。',
  WALLET_CHAIN_CHANGED: '錢包網路已改變，請重新連接。',
  WALLET_CHAIN_UNSUPPORTED: '無法識別錢包目前的網路，請重新連接後再試。',
  L1_WALLET_CHAIN_UNSUPPORTED: '目前錢包網路與 Hyperliquid 訂單簽名域不相容，訂單直簽暫不可用。',
  SIGNATURE_EXPIRED: '等待超過兩分鐘，結果已作廢。請先關閉錢包中的舊請求。',
  WALLET_REQUEST_PENDING: '錢包還有未結束的請求，請先在錢包中處理或關閉它。',
  TYPED_DATA_UNSUPPORTED: '此錢包未支援所需的簽名方法；本站不會改用其他簽名或錢包。',
  SIGNER_MISMATCH: '簽名地址與已連接帳戶不同，檢查未通過。',
  INVALID_SIGNATURE: '錢包返回的簽名無法驗證，檢查未通過。',
  WALLET_SIGNING_FAILED: '錢包未完成簽名。可能不接受此簽名網路或方法，請保留彈窗的錯誤文字。',
};
type Snapshot = ReturnType<WalletController['getSnapshot']>;
export default function WalletCheck() {
  const controller = useRef<WalletController | null>(null);
  const signer = useRef<ExecutionSigner | null>(null);
  const unlisten = useRef<(() => void) | null>(null);
  const [wallet, setWallet] = useState<Snapshot | null>(null);
  const [choice, setChoice] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [signing, setSigning] = useState<SigningState>({ status: 'idle', code: null });
  useEffect(() => {
    const control = new WalletController();
    controller.current = control;
    const stop = control.subscribe(() => {
      setWallet(control.getSnapshot());
      setAcknowledged(false);
    });
    const host = window as unknown as { ethereum?: unknown; binancew3w?: { ethereum?: unknown } };
    control.start(window, host.ethereum, host.binancew3w?.ethereum);
    const qr = new BinanceQrProvider();
    control.addRemoteWallet(
      { id: BINANCE_QR_ID, name: 'Binance App 手機掃碼', rdns: 'com.binance.wallet.qr' },
      qr,
      () => qr.endSession(),
    );
    const leave = () => {
      signer.current?.dispose();
      control.disconnect();
    };
    window.addEventListener('pagehide', leave);
    return () => {
      unlisten.current?.();
      signer.current?.dispose();
      stop();
      control.dispose();
      qr.endSession();
      window.removeEventListener('pagehide', leave);
      controller.current = null;
    };
  }, []);
  const selected = choice || wallet?.choices[0]?.id || '';
  const pending = signing.status === 'awaiting_signature';
  const check = async () => {
    if (!acknowledged) return;
    try {
      unlisten.current?.();
      signer.current?.dispose();
      const next = new ExecutionSigner(controller.current!.signingBinding());
      signer.current = next;
      unlisten.current = next.subscribe(() => setSigning(next.getSnapshot()));
      await next.checkCompatibility(location.origin);
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code
          : 'WALLET_SIGNING_FAILED';
      // Cancellation/context state has already been published by this signer.
      if (
        signer.current?.getSnapshot().status !== 'cancelled' &&
        signer.current?.getSnapshot().status !== 'invalidated'
      )
        setSigning({ status: 'error', code });
    }
  };
  return (
    <main>
      <header>
        <Link className="brand" href="/">
          StockPerp.
        </Link>
        <span className="badge">Testnet · 錢包檢查</span>
      </header>
      <section className="intro">
        <p className="eyebrow">S2-04 / WALLET CHECK</p>
        <h1>錢包基礎簽名檢查</h1>
        <p>
          檢查目前網路上的訊息簽名與地址是否一致，不需要測試幣。這不是 Hyperliquid 訂單簽名驗收。
        </p>
        <p>不下單、不轉帳、不授權資產，也不收取費用。本站不會保存簽名。</p>
      </section>
      <section className="wallet-check-panel">
        <h2>1. 選擇並連接錢包</h2>
        <div className="toolbar">
          <label>
            錢包提供方
            <select
              aria-label="錢包提供方"
              value={selected}
              disabled={pending}
              onChange={(event) => {
                signer.current?.invalidate();
                controller.current?.disconnect();
                setSigning({ status: 'idle', code: null });
                setChoice(event.target.value);
              }}
            >
              <option value="" disabled>
                選擇錢包
              </option>
              {wallet?.choices.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={!selected || pending || wallet?.status === 'connecting'}
            onClick={() => {
              signer.current?.invalidate();
              setSigning({ status: 'idle', code: null });
              void controller.current?.connect(selected);
            }}
          >
            連接錢包
          </button>
          <button
            disabled={wallet?.status !== 'connected' && wallet?.status !== 'connecting'}
            onClick={() => controller.current?.disconnect()}
          >
            斷開本站連接
          </button>
        </div>
        <p role="status">連接狀態：{wallet?.status ?? 'disconnected'}</p>
        {wallet?.address && (
          <p className="wallet-address" data-testid="connected-address">
            {wallet.address}
          </p>
        )}
        {wallet?.error && (
          <p role="alert">未能連接：{wallet.error}。請檢查錢包是否已解鎖，或重新連接。</p>
        )}
        <p className="muted">
          擴充功能請先安裝並解鎖；手機請用幣安 App 錢包中的掃一掃。刷新頁面後需要重新連接。
        </p>
      </section>
      <section className="wallet-check-panel">
        <h2>2. 檢查簽名</h2>
        <p>
          錢包會顯示 <strong>StockPerp Wallet Check</strong>
          ，訊息包含本站網址、你的地址，以及「Wallet compatibility check only. No order or asset
          authorization.」。請核對後再決定是否確認。
        </p>
        <p className="muted">
          檢查訊息使用錢包目前的網路，不會要求切換網路。連接後請核對下方鏈標識與錢包彈窗一致。
        </p>
        {wallet?.chainId && (
          <p data-testid="check-chain">
            檢查訊息鏈標識：{BigInt(wallet.chainId).toString()}（錢包目前網路）
          </p>
        )}
        <p className="muted" data-testid="order-signing-status">
          Hyperliquid 訂單直簽：尚未完成相容性驗證，暫不可用。基礎檢查通過不會開啟下單功能。
        </p>
        <label className="check-consent">
          <input
            type="checkbox"
            checked={acknowledged}
            disabled={wallet?.status !== 'connected' || pending}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          我了解這只是一則簽名檢查訊息
        </label>
        <div className="toolbar">
          <button
            disabled={!acknowledged || wallet?.status !== 'connected' || pending}
            onClick={() => void check()}
          >
            基礎簽名檢查（不下單）
          </button>
          {pending && <button onClick={() => signer.current?.cancel()}>取消等待</button>}
        </div>
        <div aria-live="polite" data-testid="signing-result">
          {pending && <p>等待錢包確認… 手機掃碼連接請在幣安 App 中查看簽名請求。</p>}
          {signing.status === 'verified' && (
            <p className="success">
              基礎簽名檢查通過，簽名地址一致。Hyperliquid 訂單直簽仍不可用。
            </p>
          )}
          {signing.code && <p role="alert">{explanations[signing.code] ?? signing.code}</p>}
        </div>
      </section>
      <footer>此頁不連接交易所帳戶或提交交易。訂單執行與實際交易驗收在後續階段完成。</footer>
    </main>
  );
}
