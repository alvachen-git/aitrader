import { ReadOnlyHttpTransport, type HttpSnapshot } from './http';
import { MarketRegistry } from './markets/registry';
import {
  decodePublicResponse,
  parsePublicInfoRequest,
  type PublicInfoRequest,
  type PublicResponse,
} from './schemas/public';

export type PublicSnapshot = Readonly<{
  network: 'mainnet';
  request: PublicInfoRequest;
  receivedAtMs: number;
  sourceEventAtMs: number | null;
  response: PublicResponse;
  evidence: HttpSnapshot;
}>;

export class PublicInfoReader {
  constructor(readonly transport = new ReadOnlyHttpTransport()) {}
  async request(input: PublicInfoRequest, signal?: AbortSignal): Promise<PublicSnapshot> {
    const request = parsePublicInfoRequest(input);
    const evidence = await this.transport.request('info', request, signal);
    const response = decodePublicResponse(request, evidence.data);
    return {
      network: 'mainnet',
      request,
      receivedAtMs: evidence.receivedAtMs,
      sourceEventAtMs: response.type === 'l2Book' ? (response.data?.time ?? null) : null,
      response,
      evidence,
    };
  }
  /** At most three sequential queries. No polling, retry or implicit startup I/O. */
  async loadMarketRegistry(signal?: AbortSignal): Promise<MarketRegistry> {
    const dexs = await this.request({ type: 'perpDexs' }, signal);
    const spot = await this.request({ type: 'spotMeta' }, signal);
    if (dexs.response.type !== 'perpDexs' || spot.response.type !== 'spotMeta')
      throw new Error('Unexpected response discriminant.');
    if (!dexs.response.data.some((row) => row?.value?.name === 'xyz'))
      return MarketRegistry.create({
        perpDexs: dexs.response,
        spotMeta: spot.response,
        sources: [],
      });
    const pair = await this.request({ type: 'metaAndAssetCtxs', dex: 'xyz' }, signal);
    if (
      dexs.response.type !== 'perpDexs' ||
      spot.response.type !== 'spotMeta' ||
      pair.response.type !== 'metaAndAssetCtxs'
    )
      throw new Error('Unexpected response discriminant.');
    return MarketRegistry.create({
      perpDexs: dexs.response,
      spotMeta: spot.response,
      sources: [{ dex: 'xyz', receivedAtMs: pair.receivedAtMs, response: pair.response }],
    });
  }
}
