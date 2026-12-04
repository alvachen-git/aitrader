import { WeightedReadScheduler } from './read-scheduler';
import { ReadOnlyHttpTransport } from './http';
import { parseInfoRequest, type InfoRequest } from './policy';
import { PublicInfoReader, type PublicSnapshot } from './public-reader';
import { AccountInfoReader, type AccountSnapshot } from './account/reader';
import { requestWeight, publicReservation } from './quotes/scheduler';
import type { PublicInfoRequest } from './schemas/public';
import type { AccountRequest } from './account/schema';

/** One page-wide queue and budget for both quote and account reads; no address caching after settle. */
export class S1ReadScheduler {
  readonly queue: WeightedReadScheduler<InfoRequest, PublicSnapshot | AccountSnapshot>;
  readonly public;
  readonly account;
  constructor(transport = new ReadOnlyHttpTransport()) {
    const publicReader = new PublicInfoReader(transport);
    const accountReader = new AccountInfoReader(transport);
    this.queue = new WeightedReadScheduler<InfoRequest, PublicSnapshot | AccountSnapshot>(
      {
        request: (request: InfoRequest, signal?: AbortSignal) =>
          'user' in request
            ? accountReader.request(request, signal)
            : publicReader.request(request, signal),
      },
      {
        parse: (request) => {
          const parsed = parseInfoRequest('info', request);
          return 'user' in parsed ? { ...parsed, user: parsed.user.toLowerCase() } : parsed;
        },
        reserve: (request) =>
          'user' in request ? accountWeight(request) : publicReservation(request),
        actual: (request, response) =>
          'user' in request
            ? accountWeight(request)
            : requestWeight(request, response as PublicSnapshot),
      },
    );
    this.public = {
      request: (request: PublicInfoRequest, signal?: AbortSignal) =>
        this.queue.request(request, signal) as Promise<PublicSnapshot>,
    };
    this.account = {
      request: (request: AccountRequest, signal?: AbortSignal) =>
        this.queue.request(request, signal) as Promise<AccountSnapshot>,
    };
  }
  get metrics() {
    return this.queue.metrics;
  }
  dispose() {
    this.queue.dispose();
  }
}
export function accountWeight(request: AccountRequest) {
  return ['clearinghouseState', 'spotClearinghouseState'].includes(request.type) ? 2 : 20;
}
