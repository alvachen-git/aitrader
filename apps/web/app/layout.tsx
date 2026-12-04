import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: 'StockPerp · Stock perpetuals',
  description: 'Live stock perpetuals, order books and existing accounts. Mainnet read only.',
  robots: { index: false, follow: false },
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
