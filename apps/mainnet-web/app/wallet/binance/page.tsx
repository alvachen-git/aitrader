'use client';
import { useEffect } from 'react';
import { startBinanceFrame } from '@stockperp/execution-client/wallet/binance-frame';
export default function BinanceFrame() {
  useEffect(() => startBinanceFrame(), []);
  return <p className="binance-frame-status">幣安 App 掃碼連接 · 請在手機錢包確認請求</p>;
}
