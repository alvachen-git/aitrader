'use client';

import { useEffect, useState } from 'react';
import { startBinanceFrame } from '@stockperp/hyperliquid-adapter';

export default function BinanceWalletFrame() {
  const [failed, setFailed] = useState(false);
  const [english, setEnglish] = useState(false);
  useEffect(() => {
    setEnglish(new URLSearchParams(location.search).get('lang') === 'en');
    try {
      return startBinanceFrame();
    } catch {
      setFailed(true);
    }
  }, []);
  return (
    <p className="binance-frame-status" role="status">
      {failed
        ? english
          ? 'Unable to start a temporary wallet session. Close and retry.'
          : '無法建立臨時錢包會話，請關閉後重試。'
        : english
          ? 'Preparing Binance Wallet… If the QR code does not appear, close and retry.'
          : '正在準備幣安錢包連接… 若未出現二維碼，請關閉後重試。'}
    </p>
  );
}
