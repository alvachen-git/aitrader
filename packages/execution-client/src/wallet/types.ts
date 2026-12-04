export interface WalletReadProvider {
  request(input: { method: string; params?: readonly unknown[] }): Promise<unknown>;
}
export interface SigningBinding {
  readonly provider: WalletReadProvider;
  readonly walletId: string;
  readonly account: string;
  readonly chainId: string;
  isCurrent(): boolean;
  onInvalidate(callback: () => void): () => void;
}
