import type { Metadata } from 'next';
import './style.css';
export const metadata: Metadata = {
  title: 'StockPerp · Testnet',
  description: '股票永續合約測試網交易 · 行情、圖表與訂單',
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-Hant">
      <body>{children}</body>
    </html>
  );
}
