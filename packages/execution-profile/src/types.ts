export type ExecutionNetwork = 'testnet' | 'mainnet';
export type TrialWindow = Readonly<{ id: string; startsAt: number; endsAt: number }>;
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
  trial: TrialWindow | null;
  accounts: readonly string[];
  openingMarkets: readonly string[];
  maxBatchOrders: number;
  maxBatchNotional: string | null;
}>;
