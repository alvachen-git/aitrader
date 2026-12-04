import { ReadOnlyHttpTransport, type HttpSnapshot } from '../http';
import {
  decodeAccountResponse,
  parseAccountRequest,
  type AccountRequest,
  type AccountResponse,
} from './schema';
export type AccountSnapshot = {
  network: 'mainnet';
  request: AccountRequest;
  receivedAtMs: number;
  sourceEventAtMs: number | null;
  response: AccountResponse;
  evidence: HttpSnapshot;
};
export interface AccountReader {
  request(input: AccountRequest, signal?: AbortSignal): Promise<AccountSnapshot>;
}
export class AccountInfoReader implements AccountReader {
  constructor(readonly transport = new ReadOnlyHttpTransport()) {}
  async request(input: AccountRequest, signal?: AbortSignal): Promise<AccountSnapshot> {
    const request = parseAccountRequest(input);
    const evidence = await this.transport.request('info', request, signal);
    const response = decodeAccountResponse(request, evidence.data);
    return {
      network: 'mainnet',
      request,
      receivedAtMs: evidence.receivedAtMs,
      sourceEventAtMs: response.type === 'clearinghouseState' ? response.data.time : null,
      response,
      evidence,
    };
  }
}
