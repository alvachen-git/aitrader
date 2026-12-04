import { S1_ENVIRONMENT } from '@stockperp/domain';
import { parseInfoRequest, type InfoRequest } from './policy';

export class ReadOnlyHttpError extends Error {
  constructor(
    readonly code: 'HTTP_ERROR' | 'INVALID_JSON' | 'BODY_TOO_LARGE',
    readonly status?: number,
  ) {
    super(status === undefined ? code : code + ' (' + status + ')');
    this.name = 'ReadOnlyHttpError';
  }
}

export type HttpSnapshot = Readonly<{
  request: InfoRequest;
  endpoint: typeof S1_ENVIRONMENT.infoUrl;
  status: number;
  startedAtMs: number;
  receivedAtMs: number;
  rawText: string;
  /** Untyped transport boundary; public and account readers validate their own responses. */
  data: unknown;
}>;

async function readBoundedBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 5 * 1024 * 1024) {
        await reader.cancel();
        throw new ReadOnlyHttpError('BODY_TOO_LARGE');
      }
      chunks.push(decoder.decode(next.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } finally {
    reader.releaseLock();
  }
}

export class ReadOnlyHttpTransport {
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  constructor(options: { fetch?: typeof fetch; timeoutMs?: number } = {}) {
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    if (!Number.isInteger(this.#timeoutMs) || this.#timeoutMs < 1 || this.#timeoutMs > 60_000) {
      throw new RangeError('timeoutMs must be an integer from 1 to 60000.');
    }
  }

  async request(endpoint: unknown, payload: unknown, signal?: AbortSignal): Promise<HttpSnapshot> {
    const request = parseInfoRequest(endpoint, payload);
    signal?.throwIfAborted();
    const timeout = new AbortController();
    const timer = setTimeout(
      () => timeout.abort(new DOMException('Read request timed out.', 'TimeoutError')),
      this.#timeoutMs,
    );
    const combinedSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    const startedAtMs = Date.now();
    try {
      const response = await this.#fetch(S1_ENVIRONMENT.infoUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(request),
        signal: combinedSignal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ReadOnlyHttpError('HTTP_ERROR', response.status);
      }
      const rawText = await readBoundedBody(response);
      let data: unknown;
      try {
        data = JSON.parse(rawText) as unknown;
      } catch {
        throw new ReadOnlyHttpError('INVALID_JSON', response.status);
      }
      return {
        request,
        endpoint: S1_ENVIRONMENT.infoUrl,
        status: response.status,
        startedAtMs,
        receivedAtMs: Date.now(),
        rawText,
        data,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
