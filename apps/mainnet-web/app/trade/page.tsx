import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import TradePage from '@stockperp/trading-ui/trade';
export default function Page() {
  if (EXECUTION_PROFILE.network !== 'mainnet') throw new Error('APP_NETWORK_MISMATCH');
  return <TradePage />;
}
