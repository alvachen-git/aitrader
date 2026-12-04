import { expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../../packages/hyperliquid-adapter/src/wallet/binance-frame';
import { BinanceQrProvider } from '../../packages/hyperliquid-adapter/src/wallet/binance-qr';

it('keeps each QR session storage separate and disposable', () => {
  const first = createMemoryStorage(),
    second = createMemoryStorage();
  first.setItem('connect-session', 'session');
  expect(second.getItem('connect-session')).toBeNull();
  expect(first.key(0)).toBe('connect-session');
  expect(first.length).toBe(1);
  first.clear();
  expect(first.getItem('connect-session')).toBeNull();
});
it.each([
  'eth_sendTransaction',
  'personal_sign',
  'eth_signTypedData_v4',
  'wallet_switchEthereumChain',
])('blocks %s before touching the DOM or SDK', async (method) => {
  await expect(new BinanceQrProvider().request({ method })).rejects.toThrow();
});
it('does not create a frame when checking a disconnected session', async () => {
  const qr = new BinanceQrProvider(),
    callback = vi.fn();
  qr.on('accountsChanged', callback);
  await expect(qr.request({ method: 'eth_accounts' })).rejects.toThrow('WALLET_NOT_CONNECTED');
  qr.removeListener('accountsChanged', callback);
  qr.endSession();
  expect(callback).not.toHaveBeenCalled();
});
