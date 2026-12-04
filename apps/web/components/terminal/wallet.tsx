'use client';
import { useState } from 'react';
import { BINANCE_QR_ID, type TerminalSession } from '@stockperp/hyperliquid-adapter';
import { WalletDialog } from '../ui/dialog';
import { statusLabel, walletError, type Copy } from './copy';
export function TerminalWallet({
  session,
  wallet,
  t,
}: {
  session: TerminalSession | null;
  wallet: ReturnType<TerminalSession['getSnapshot']>['wallet'] | undefined;
  t: Copy;
}) {
  const [open, setOpen] = useState(false),
    [provider, setProvider] = useState('');
  return (
    <>
      <button className="terminal-wallet-button" onClick={() => setOpen(true)}>
        {wallet?.address ? wallet.address.slice(0, 6) + '…' + wallet.address.slice(-4) : t.connect}
      </button>
      <WalletDialog
        open={open}
        onOpenChange={setOpen}
        title={t.wallet}
        description={t.walletNote}
        close={t.close}
      >
        <label className="terminal-field">
          {t.provider}
          <select
            value={provider}
            aria-label={t.provider}
            onChange={(event) => {
              session?.wallet.disconnect();
              setProvider(event.target.value);
            }}
          >
            <option value="">{t.choose}</option>
            {wallet?.choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.id === BINANCE_QR_ID ? 'Binance Wallet · App QR' : choice.name}
              </option>
            ))}
          </select>
        </label>
        {!wallet?.choices.some((choice) => choice.discovery !== 'remote') && <p>{t.noExtension}</p>}
        <p>{t.qrNote}</p>
        <p>{statusLabel(wallet?.status, t)}</p>
        {wallet?.address && <p className="terminal-address">{wallet.address}</p>}
        {wallet?.error && <p role="alert">{walletError(wallet.error, t)}</p>}
        <div className="terminal-actions">
          <button
            className="terminal-primary"
            disabled={!provider || wallet?.status === 'connecting'}
            onClick={() => {
              if (provider === BINANCE_QR_ID) setOpen(false);
              void session?.wallet.connect(provider);
            }}
          >
            {t.connectRead}
          </button>
          <button
            disabled={!wallet?.address && wallet?.status !== 'connecting'}
            onClick={() => session?.wallet.disconnect()}
          >
            {t.disconnect}
          </button>
        </div>
      </WalletDialog>
      {!open && wallet?.error && (
        <span role="alert" className="terminal-wallet-error">
          {walletError(wallet.error, t)}
        </span>
      )}
    </>
  );
}
