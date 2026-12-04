import type { Metadata } from 'next';
import './style.css';
export const metadata: Metadata = {
  title: 'StockPerp · Mainnet',
  description: '股票永續合約主網 · 行情、帳戶與交易',
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-Hant">
      <body>{children}</body>
    </html>
  );
}
