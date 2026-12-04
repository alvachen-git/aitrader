import { testnetCacheKey, type TestnetReference } from '@stockperp/execution-domain';
import { TestnetPublicTransport, invalidateMetadataReads, INSTRUMENT_CACHE_MS } from './http';
import { RateLimitWaitError, type RequestPriority } from './rate-budget';
import { decodeTestnetBook } from './public';
import { TestnetRegistry } from './registry';
import { decodeXyzOpening } from './xyz-opening';
import { ReadBatch } from './read-batch';

/** Fresh independent metadata reads and one-shot books; no persistence or write API. */
export class TestnetPublicReader {
  readonly #transport = new TestnetPublicTransport();
  private registryEpoch = 0;
  private tradingRegistry: { value: TestnetRegistry; startedAt: number } | null = null;
  invalidateTradingRegistry(clearShared = true) {
    if (clearShared) invalidateMetadataReads();
    this.registryEpoch++;
    this.tradingRegistry = null;
  }
  /** Stable instrument definitions only. Never caches account, funds, book, fees or XYZ limits. */
  async loadTradingRegistry(
    signal?: AbortSignal,
    batch?: ReadBatch,
    priority: RequestPriority = 'normal',
  ) {
    signal?.throwIfAborted();
    const cached = this.tradingRegistry,
      startedAt = Date.now();
    if (
      cached &&
      startedAt >= cached.startedAt &&
      startedAt - cached.startedAt < INSTRUMENT_CACHE_MS
    )
      return cached.value;
    const epoch = this.registryEpoch;
    const value = await this.loadRegistry(signal, batch, priority);
    signal?.throwIfAborted();
    if (epoch === this.registryEpoch)
      this.tradingRegistry = { value, startedAt: Math.min(startedAt, value.receivedAtMs) };
    return value;
  }
  async readXyzOpening(
    registry: TestnetRegistry,
    reference: TestnetReference,
    signal?: AbortSignal,
  ) {
    const market = registry.assertCurrent(reference);
    if (market.reference.key.dex !== 'xyz') throw new Error('XYZ_RULES_UNVERIFIED');
    try {
      const snapshots = await Promise.all(
        ['metaAndAssetCtxs', 'perpDexLimits', 'perpsAtOpenInterestCap'].map((type) =>
          this.#transport.request({ type, dex: 'xyz' }, signal),
        ),
      );
      return decodeXyzOpening(registry, market.reference, snapshots);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof RateLimitWaitError) throw error;
      if (error instanceof Error && error.message === 'PREVIEW_CHANGED') throw error;
      throw new Error('XYZ_RULES_UNVERIFIED', { cause: error });
    }
  }
  async loadRegistry(
    signal?: AbortSignal,
    batch?: ReadBatch,
    priority: RequestPriority = 'normal',
  ) {
    const snapshots = await Promise.all(
      [
        { type: 'perpDexs' },
        { type: 'meta', dex: '' },
        { type: 'meta', dex: 'xyz' },
        { type: 'spotMeta' },
      ].map((request) =>
        batch
          ? batch.run(() => this.#transport.request(request, signal, priority, batch.onRateWait))
          : this.#transport.request(request, signal, priority),
      ),
    );
    return TestnetRegistry.create(snapshots);
  }
  async readBookForCoin(coin: string, signal: AbortSignal, batch: ReadBatch) {
    const snapshot = await batch.run(() =>
      this.#transport.request({ type: 'l2Book', coin }, signal, 'normal', batch.onRateWait),
    );
    return { receivedAtMs: snapshot.receivedAtMs, book: decodeTestnetBook(snapshot.data, coin) };
  }
  async readXyzSnapshots(signal: AbortSignal, batch: ReadBatch) {
    try {
      return await Promise.all(
        ['metaAndAssetCtxs', 'perpDexLimits', 'perpsAtOpenInterestCap'].map((type) =>
          batch.run(() =>
            this.#transport.request({ type, dex: 'xyz' }, signal, 'normal', batch.onRateWait),
          ),
        ),
      );
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RateLimitWaitError) throw error;
      throw new Error('XYZ_RULES_UNVERIFIED', { cause: error });
    }
  }
  async readBook(
    registry: TestnetRegistry,
    reference: TestnetReference,
    signal?: AbortSignal,
    priority: RequestPriority = 'normal',
  ) {
    const market = registry.assertCurrent(reference);
    const key = testnetCacheKey(market.reference);
    const snapshot = await this.#transport.request(
      { type: 'l2Book', coin: market.reference.key.coin },
      signal,
      priority,
    );
    return {
      key,
      receivedAtMs: snapshot.receivedAtMs,
      book: decodeTestnetBook(snapshot.data, market.reference.key.coin),
    };
  }
}
