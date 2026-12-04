export type ExecutionNetwork = 'testnet' | 'mainnet';
export type ExecutionProfile = Readonly<{
  network: ExecutionNetwork;
  chain: 'Testnet' | 'Mainnet';
  source: 'a' | 'b';
  infoUrl: string;
  exchangeUrl: string;
  wsUrl: string;
  officialUrl: string;
  sessionName: string;
  mode: 'preview' | 'controlled' | 'testnet';
  accounts: readonly string[];
  openingMarkets: readonly string[];
  maxBatchOrders: number;
  maxBatchNotional: string | null;
}>;
