import { PublicInfoReader, type PublicSnapshot } from '../public-reader';
import { parsePublicInfoRequest, type PublicInfoRequest } from '../schemas/public';
import { intervalMs } from './protocol';

export interface PublicReader {
  request(request: PublicInfoRequest, signal?: AbortSignal): Promise<PublicSnapshot>;
}
import { WeightedReadScheduler, type ReadSchedulerEvent } from '../read-scheduler';
export { reconnectDelay } from './backoff';
export function requestWeight(request: PublicInfoRequest, response?: PublicSnapshot): number {
  const base = request.type === 'l2Book' ? 2 : 20;
  const data = response?.response.data;
  const count = Array.isArray(data) ? data.length : 0;
  if (request.type === 'recentTrades') return base + Math.ceil(count / 20);
  if (request.type === 'candleSnapshot') return base + Math.ceil(count / 60);
  return base;
}
export type SchedulerEvent = ReadSchedulerEvent<PublicInfoRequest>;
export class PublicRequestScheduler extends WeightedReadScheduler<
  PublicInfoRequest,
  PublicSnapshot
> {
  constructor(
    reader: PublicReader = new PublicInfoReader(),
    options: {
      budgetPerMinute?: number;
      maxRetries?: number;
      random?: () => number;
      onEvent?: (event: SchedulerEvent) => void;
    } = {},
  ) {
    super(
      reader,
      {
        parse: parsePublicInfoRequest,
        reserve: publicReservation,
        actual: requestWeight,
      },
      options,
    );
  }
}
export function publicReservation(request: PublicInfoRequest): number {
  if (request.type === 'recentTrades') return 120;
  if (request.type === 'candleSnapshot')
    return (
      20 +
      Math.ceil(
        Math.min(
          5000,
          Math.ceil(
            (request.req.endTime - request.req.startTime) / intervalMs[request.req.interval],
          ) + 2,
        ) / 60,
      )
    );
  return requestWeight(request);
}
