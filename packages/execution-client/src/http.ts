import { assertWriteAccess } from '@stockperp/execution-domain';
import { BrowserIntentJournal } from './journal';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import {
  TESTNET_ENVIRONMENT,
  executionScopeSchema,
  recoveryRequestSchema,
  type ExecutionScope,
  addressSchema,
  executionEnvelopeSchema,
  approvalEnvelopeSchema,
} from '@stockperp/execution-domain';
import { z } from 'zod';
import { TestnetExchangeSocket } from './exchange-socket';
import {
  browserRateBudget,
  infoWeight,
  responseWeight,
  responseAllowance,
  limitedResponse,
  retryAfterMs,
  type RequestPriority,
} from './rate-budget';
const browserBudget = () => typeof window !== 'undefined' && !!globalThis.indexedDB;

export const publicRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('recentTrades'),
    coin: z.enum(['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD']),
  }),
  z.strictObject({ type: z.literal('perpDexs') }),
  z.strictObject({ type: z.literal('meta'), dex: z.enum(['', 'xyz']) }),
  z.strictObject({ type: z.literal('spotMeta') }),
  z.strictObject({ type: z.literal('metaAndAssetCtxs'), dex: z.enum(['', 'xyz']) }),
  z.strictObject({
    type: z.literal('candleSnapshot'),
    req: z
      .strictObject({
        coin: z.enum(['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD']),
        interval: z.enum(['15m', '1h', '4h', '1d']),
        startTime: z.number().int().nonnegative().safe(),
        endTime: z.number().int().nonnegative().safe(),
      })
      .refine((r) => r.endTime > r.startTime && r.endTime - r.startTime <= 400 * 86400000),
  }),
  z.strictObject({ type: z.literal('perpDexLimits'), dex: z.literal('xyz') }),
  z.strictObject({ type: z.literal('perpsAtOpenInterestCap'), dex: z.literal('xyz') }),
  z.strictObject({
    type: z.literal('l2Book'),
    coin: z.enum(['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD']),
  }),
]);
export type TestnetPublicRequest = z.infer<typeof publicRequestSchema>;

export class TestnetReadError extends Error {
  constructor(
    readonly code: 'HTTP_ERROR' | 'BODY_TOO_LARGE' | 'INVALID_JSON' | 'WRONG_ORIGIN',
    readonly status?: number,
  ) {
    super(status === undefined ? code : `${code} (${status})`);
    this.name = 'TestnetReadError';
  }
}

/** Both capabilities share only fixed-origin read mechanics; their request allowlists stay separate. */
async function requestInfo(
  request: unknown,
  signal?: AbortSignal,
  priority: RequestPriority = 'normal',
  waiting?: (retryAfterMs: number) => void,
) {
  signal?.throwIfAborted();
  const type = (request as { type: string }).type;
  const permit = browserBudget()
    ? await browserRateBudget.read(
        infoWeight(type) + responseAllowance(request as Parameters<typeof responseAllowance>[0]),
        priority,
        signal,
        waiting,
      )
    : null;
  if (signal?.aborted) {
    // Admission completed but no request has been dispatched.
    if (permit) await browserRateBudget.settle(permit, 0);
    signal.throwIfAborted();
  }
  // Large history reads reserve their maximum response weight before dispatch. Once sent,
  // drain their bounded response even if the UI moves on, so the actual weight can settle.
  // The canceled consumer rejects immediately and never receives/commits that late response.
  const drainForSettlement =
    permit !== null && responseAllowance(request as Parameters<typeof responseAllowance>[0]) > 0;
  const operation = (async () => {
    const timeout = new AbortController();
    const timer = setTimeout(
      () => timeout.abort(new DOMException('Read timed out.', 'TimeoutError')),
      10_000,
    );
    const startedAtMs = Date.now();
    try {
      const response = await fetch(TESTNET_ENVIRONMENT.infoUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(request),
        signal:
          signal && !drainForSettlement
            ? AbortSignal.any([signal, timeout.signal])
            : timeout.signal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
      if (response.redirected || response.url !== TESTNET_ENVIRONMENT.infoUrl) {
        await response.body?.cancel();
        throw new TestnetReadError('WRONG_ORIGIN');
      }
      if (!response.ok) {
        if (response.status === 429 && browserBudget())
          await browserRateBudget.penalize(
            undefined,
            retryAfterMs(response.headers.get('retry-after')),
          );
        await response.body?.cancel();
        throw new TestnetReadError('HTTP_ERROR', response.status);
      }
      const reader = response.body?.getReader();
      let bytes = 0;
      let text = '';
      const decoder = new TextDecoder();
      try {
        if (reader)
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            bytes += next.value.byteLength;
            if (bytes > 5 * 1024 * 1024) {
              await reader.cancel();
              throw new TestnetReadError('BODY_TOO_LARGE');
            }
            text += decoder.decode(next.value, { stream: true });
          }
        text += decoder.decode();
      } finally {
        reader?.releaseLock();
      }
      let data: unknown;
      try {
        data = JSON.parse(text) as unknown;
      } catch {
        throw new TestnetReadError('INVALID_JSON');
      }
      if (permit)
        await browserRateBudget.settle(permit, infoWeight(type) + responseWeight(type, data));
      return {
        network: EXECUTION_PROFILE.network,
        endpoint: TESTNET_ENVIRONMENT.infoUrl,
        request,
        startedAtMs,
        receivedAtMs: Date.now(),
        data,
      };
    } finally {
      clearTimeout(timer);
    }
  })();
  return awaitSharedRead(operation, signal);
}
// Stable definitions only, shared by chart/dashboard/execution readers. Never caches account facts or quotes.
export const INSTRUMENT_CACHE_MS = 60_000;
const metadataReads = new Map<string, { at: number; value: ReturnType<typeof requestInfo> }>();
let metadataEpoch = 0;
const metadataStoragePrefix = `stockperp:${EXECUTION_PROFILE.network}:instruments:v1:`;
const instrumentRequests: TestnetPublicRequest[] = [
  { type: 'perpDexs' },
  { type: 'meta', dex: '' },
  { type: 'meta', dex: 'xyz' },
  { type: 'spotMeta' },
];
const storedMetadataSchema = z.object({
  network: z.literal(EXECUTION_PROFILE.network),
  endpoint: z.literal(TESTNET_ENVIRONMENT.infoUrl),
  request: publicRequestSchema,
  startedAtMs: z.number().finite(),
  receivedAtMs: z.number().finite(),
  data: z.unknown(),
});
function storedMetadata(key: string): Awaited<ReturnType<typeof requestInfo>> | null {
  try {
    const raw = localStorage.getItem(metadataStoragePrefix + key);
    if (!raw || raw.length > 5 * 1024 * 1024) return null;
    const value = storedMetadataSchema.parse(JSON.parse(raw)),
      now = Date.now();
    if (
      JSON.stringify(value.request) !== key ||
      value.startedAtMs > value.receivedAtMs ||
      value.receivedAtMs > now ||
      now - value.startedAtMs >= INSTRUMENT_CACHE_MS
    )
      return null;
    // These are public definitions only. Registry/domain decoding still validates their content.
    return value;
  } catch {
    return null;
  }
}
export function invalidateMetadataReads() {
  metadataEpoch++;
  metadataReads.clear();
  for (const request of instrumentRequests) {
    try {
      localStorage.removeItem(metadataStoragePrefix + JSON.stringify(request));
    } catch {
      /* optional cache */
    }
  }
}
function publicInfo(
  request: TestnetPublicRequest,
  signal?: AbortSignal,
  priority: RequestPriority = 'normal',
  waiting?: (retryAfterMs: number) => void,
) {
  if (!browserBudget() || !['perpDexs', 'meta', 'spotMeta'].includes(request.type))
    return requestInfo(request, signal, priority, waiting);
  signal?.throwIfAborted();
  const key = JSON.stringify(request),
    now = Date.now(),
    old = metadataReads.get(key);
  if (old && now >= old.at && now - old.at < INSTRUMENT_CACHE_MS) {
    // A caller leaving the page must not cancel another caller's shared public read.
    return awaitSharedRead(old.value, signal);
  }
  const epoch = metadataEpoch;
  const fetchMetadata = async () => {
    const cached = storedMetadata(key);
    if (cached) return cached;
    const fresh = await requestInfo(request, undefined, priority, waiting);
    try {
      if (metadataEpoch === epoch)
        localStorage.setItem(metadataStoragePrefix + key, JSON.stringify(fresh));
    } catch {
      /* optional cache */
    }
    return fresh;
  };
  // Share static definitions across reloads/tabs without persisting account facts or signing keys.
  const value =
    typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request(metadataStoragePrefix + key, fetchMetadata)
      : fetchMetadata();
  const entry = { at: now, value };
  metadataReads.set(key, entry);
  void value.then(
    (snapshot) => {
      entry.at = Math.min(entry.at, snapshot.startedAtMs);
    },
    () => undefined,
  );
  void value.catch(() => {
    if (metadataReads.get(key) === entry) metadataReads.delete(key);
  });
  return awaitSharedRead(value, signal);
}
export function awaitSharedRead<T>(value: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return value;
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    value.then(
      (v) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) reject(signal.reason);
        else resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', abort);
        reject(e);
      },
    );
    if (signal.aborted) abort();
  });
}
/** Public pages cannot acquire account-query capability through this class. */
export class TestnetPublicTransport {
  constructor(options: Record<string, never> = {}) {
    z.strictObject({}).parse(options);
  }
  async request(
    input: unknown,
    signal?: AbortSignal,
    priority: RequestPriority = 'normal',
    waiting?: (retryAfterMs: number) => void,
  ) {
    const request = publicRequestSchema.parse(input);
    return { ...(await publicInfo(request, signal, priority, waiting)), request };
  }
}
/** Explicitly scoped recovery reads; no URL override, redirects, credentials, writes or retries. */
export class TestnetRecoveryTransport {
  private readonly scope: ExecutionScope;
  constructor(
    scope: ExecutionScope,
    private readonly priority: RequestPriority = 'background',
  ) {
    this.scope = executionScopeSchema.parse(scope);
  }
  async request(input: unknown, signal?: AbortSignal, priority: RequestPriority = this.priority) {
    const request = recoveryRequestSchema.parse(input);
    if (request.user.toLowerCase() !== this.scope.account)
      throw new Error('RECOVERY_ACCOUNT_MISMATCH');
    return {
      ...(await requestInfo(
        request,
        signal,
        this.priority === 'cancel'
          ? 'cancel'
          : request.type === 'orderStatus' && priority === 'background'
            ? 'normal'
            : priority,
      )),
      request,
    };
  }
}
const accountRequestSchema = z.union([
  z.strictObject({
    type: z.literal('userFills'),
    user: addressSchema,
    aggregateByTime: z.literal(false),
  }),
  z.strictObject({
    type: z.enum([
      'userRateLimit',
      'userAbstraction',
      'spotClearinghouseState',
      'userFees',
      'extraAgents',
      'historicalOrders',
    ]),
    user: addressSchema,
  }),
  z.strictObject({
    type: z.enum(['clearinghouseState', 'frontendOpenOrders']),
    user: addressSchema,
    dex: z.enum(['', 'xyz']),
  }),
  z.strictObject({
    type: z.literal('activeAssetData'),
    user: addressSchema,
    coin: z.enum(['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD']),
  }),
]);
export class TestnetAccountTransport {
  readonly account: string;
  constructor(account: string) {
    this.account = addressSchema.parse(account).toLowerCase();
  }
  async request(
    input: unknown,
    signal?: AbortSignal,
    priority: RequestPriority = 'normal',
    waiting?: (retryAfterMs: number) => void,
  ) {
    const request = accountRequestSchema.parse(input);
    if (request.user.toLowerCase() !== this.account) throw new Error('ACCOUNT_SCOPE_MISMATCH');
    return requestInfo(request, signal, priority, waiting);
  }
}
export const TESTNET_EXCHANGE_URL = EXECUTION_PROFILE.exchangeUrl;
/** One POST, no retry and no caller-controlled URL. Every failure after dispatch is unknown. */
export class TestnetExchangeTransport {
  private readonly socket: TestnetExchangeSocket;
  private readonly account: string | undefined;
  constructor(options: { account?: string } = {}) {
    this.account = z
      .strictObject({ account: addressSchema.optional() })
      .parse(options)
      .account?.toLowerCase();
    this.socket = new TestnetExchangeSocket(undefined, this.account);
  }
  private async receipt(raw: unknown, cancel: boolean) {
    if (browserBudget() && this.account && limitedResponse(raw))
      await browserRateBudget.penalize(this.account, 10_000, cancel);
    return raw;
  }
  warmup() {
    if (typeof window !== 'undefined') this.socket.warmup();
  }
  close() {
    this.socket.close();
  }
  async send(input: unknown, signal?: AbortSignal, onDispatch?: () => void): Promise<unknown> {
    assertWriteAccess(this.account);
    const body = z.union([executionEnvelopeSchema, approvalEnvelopeSchema]).parse(input);
    const now = Date.now();
    if (Math.abs(body.nonce - now) > 120_000) throw new Error('NONCE_EXPIRED');
    if (
      body.action.type !== 'approveAgent' &&
      (!('expiresAfter' in body) ||
        !body.expiresAfter ||
        body.expiresAfter <= now ||
        body.expiresAfter - now > 120_000)
    )
      throw new Error('INVALID_EXECUTION_EXPIRY');
    signal?.throwIfAborted();
    if (body.action.type !== 'approveAgent' && this.socket.available) {
      // No HTTP fallback after WS dispatch: it may already have executed.
      try {
        return await this.receipt(
          await this.socket.send(body, signal, onDispatch),
          body.action.type === 'cancel',
        );
      } catch (e) {
        if (browserBudget() && e instanceof Error && e.message === 'EXCHANGE_RATE_LIMITED')
          await browserRateBudget.penalize(undefined, 10_000);
        throw e;
      }
    }
    if (body.action.type !== 'approveAgent') this.warmup();
    if (EXECUTION_PROFILE.trial && body.action.type !== 'approveAgent') {
      const expiry = 'expiresAfter' in body ? body.expiresAfter : undefined;
      await new BrowserIntentJournal().verifyTrialAction(
        this.account!,
        body.action,
        body.nonce,
        expiry,
        true,
      );
      if (Date.now() >= (expiry ?? 0)) throw new Error('INVALID_EXECUTION_EXPIRY');
    }
    const timeout = AbortSignal.timeout(10_000);
    signal?.throwIfAborted();
    onDispatch?.();
    const response = await fetch(TESTNET_EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    if (response.status === 429 && browserBudget())
      await browserRateBudget.penalize(
        undefined,
        retryAfterMs(response.headers.get('retry-after')),
      );
    if (response.redirected || response.url !== TESTNET_EXCHANGE_URL || !response.ok) {
      await response.body?.cancel();
      throw new Error('EXCHANGE_RESULT_UNKNOWN');
    }
    const reader = response.body?.getReader();
    let text = '',
      bytes = 0;
    const decoder = new TextDecoder();
    try {
      if (reader)
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > 64 * 1024) {
            await reader.cancel();
            throw new Error('EXCHANGE_RESULT_UNKNOWN');
          }
          text += decoder.decode(next.value, { stream: true });
        }
      text += decoder.decode();
      return this.receipt(JSON.parse(text) as unknown, body.action.type === 'cancel');
    } finally {
      reader?.releaseLock();
    }
  }
}
