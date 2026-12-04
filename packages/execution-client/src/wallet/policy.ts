import { z } from 'zod';
import { addressSchema, assertWriteAccess } from '@stockperp/execution-domain';
import { walletTypedDataSchema } from './typed-data';
import type { WalletReadProvider } from './types';
export type { WalletReadProvider } from './types';

/** Extension read RPCs may never settle. A stopped operation must not wait on that provider. */
export async function awaitWalletRead<T>(read: () => Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason ?? new Error('REQUEST_ABORTED'));
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => reject(new Error('WALLET_CHECK_TIMEOUT')), 8_000);
  });
  try {
    return await Promise.race([read(), interrupted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

const read = z.strictObject({
  method: z.enum(['eth_requestAccounts', 'eth_accounts', 'eth_chainId']),
  params: z.tuple([]).optional(),
});
const typed = z.strictObject({
  method: z.literal('eth_signTypedData_v4'),
  params: z.tuple([addressSchema, z.string().max(12_000)]),
});
/** Both sides of the QR bridge validate; there is no general-purpose wallet RPC tunnel. */
export function createTestnetWalletProvider(provider: WalletReadProvider): WalletReadProvider {
  return Object.freeze({
    async request(input: unknown) {
      const reading = read.safeParse(input);
      if (reading.success) return provider.request({ method: reading.data.method });
      const signing = typed.safeParse(input);
      if (!signing.success) throw new Error('WALLET_METHOD_NOT_ALLOWED');
      let data;
      try {
        data = walletTypedDataSchema.parse(JSON.parse(signing.data.params[1]));
      } catch {
        throw new Error('INVALID_TESTNET_TYPED_DATA');
      }
      const account = signing.data.params[0].toLowerCase();
      if (data.primaryType !== 'WalletCheck') assertWriteAccess(account);
      if (data.primaryType === 'WalletCheck' && data.message.account !== account)
        throw new Error('ACCOUNT_CHANGED');
      return provider.request({
        method: signing.data.method,
        params: [account, JSON.stringify(data)],
      });
    },
  });
}
export function createReadOnlyWalletProvider(provider: WalletReadProvider): WalletReadProvider {
  return Object.freeze({
    async request(input: unknown) {
      const value = read.safeParse(input);
      if (!value.success) throw new Error('READ_ONLY_WALLET_METHOD');
      return provider.request({ method: value.data.method });
    },
  });
}
