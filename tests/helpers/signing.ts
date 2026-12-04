import { privateKeyToAccount } from 'viem/accounts';
import type { TypedDataDefinition } from 'viem';
import type { Page } from '@playwright/test';
// Widely public scalar 1, synthetic signatures only. Never a connected user wallet.
export const syntheticSigner = privateKeyToAccount(('0x' + '0'.repeat(63) + '1') as `0x${string}`);
export const syntheticAddress = syntheticSigner.address.toLowerCase();
export const signSynthetic = (json: string) =>
  syntheticSigner.signTypedData(JSON.parse(json) as TypedDataDefinition);
export async function mockSigningExtension(
  page: Page,
  mode: 'approve' | 'reject' | 'unsupported' | 'wait' = 'approve',
) {
  await page.exposeFunction('signSynthetic', signSynthetic);
  await page.addInitScript(
    ({ address, mode }) => {
      const events = new Map<string, Set<(...args: unknown[]) => void>>();
      const host = window as unknown as {
        binancew3w: unknown;
        signSynthetic(raw: string): Promise<string>;
        syntheticWallet: {
          calls: string[];
          approve: () => void;
          emit(name: string, value: unknown): void;
        };
      };
      const calls: string[] = [];
      const fixture = {
        calls,
        approve: () => {},
        emit(name: string, value: unknown) {
          for (const listener of events.get(name) ?? []) listener(value);
        },
      };
      host.syntheticWallet = fixture;
      host.binancew3w = {
        ethereum: {
          on(name: string, listener: (...args: unknown[]) => void) {
            const set = events.get(name) ?? new Set();
            set.add(listener);
            events.set(name, set);
          },
          removeListener(name: string, listener: (...args: unknown[]) => void) {
            events.get(name)?.delete(listener);
          },
          async request(input: { method: string; params?: unknown[] }) {
            calls.push(input.method);
            if (input.method === 'eth_requestAccounts' || input.method === 'eth_accounts')
              return [address];
            if (input.method === 'eth_chainId') return '0x38';
            if (input.method !== 'eth_signTypedData_v4') throw new Error('Unexpected method');
            const typedData = JSON.parse(input.params![1] as string);
            if (typedData.domain.chainId !== 56)
              throw { code: -32602, message: 'Signing chain must match active chain' };
            if (mode === 'reject') throw { code: 4001 };
            if (mode === 'unsupported') throw { code: 4200 };
            if (mode === 'wait')
              await new Promise<void>((resolve) => {
                fixture.approve = resolve;
              });
            return host.signSynthetic(input.params![1] as string);
          },
        },
      };
    },
    { address: syntheticAddress, mode },
  );
}
