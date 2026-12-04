import { BrowserIntentJournal } from './journal';
import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { createBudgetedSocket } from './socket-budget';
import { assertWriteAccess, executionEnvelopeSchema } from '@stockperp/execution-domain';
import { z } from 'zod';

const URL = EXECUTION_PROFILE.wsUrl;
const responseSchema = z.object({
  channel: z.literal('post'),
  data: z.object({
    id: z.number().int().safe(),
    response: z.object({ type: z.enum(['info', 'action', 'error']), payload: z.unknown() }),
  }),
});
/** A warm, fixed testnet action channel. Once send() is entered, failure is ALWAYS unknown. */
export class TestnetExchangeSocket {
  private socket: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private nextId = 0;
  private generation = 0;
  private lastMessage = 0;
  private retryAt = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private handshake: ReturnType<typeof setTimeout> | null = null;
  private pending = new Map<
    number,
    { resolve(v: unknown): void; reject(e: Error): void; cleanup(): void }
  >();
  constructor(
    private readonly createSocket: (url: string) => WebSocket = createBudgetedSocket,
    private readonly account?: string,
  ) {}
  get available() {
    return this.ready && this.socket?.readyState === 1 && !this.closed;
  }
  warmup() {
    if (this.closed || this.socket || Date.now() < this.retryAt) return;
    const generation = ++this.generation;
    try {
      const socket = this.createSocket(URL);
      this.socket = socket;
      const current = () =>
        this.socket === socket && this.generation === generation && !this.closed;
      this.handshake = setTimeout(() => {
        if (current()) this.reset();
      }, 3000);
      socket.addEventListener('open', () => {
        if (!current()) return;
        // Read-only capability probe: no orders wait for this handshake.
        try {
          socket.send(
            JSON.stringify({
              method: 'post',
              id: 0,
              request: { type: 'info', payload: { type: 'meta', dex: '' } },
            }),
          );
        } catch {
          this.reset();
        }
      });
      socket.addEventListener('message', (event) => {
        if (!current()) return;
        try {
          if (typeof event.data !== 'string' || event.data.length > 1024 * 1024)
            throw new Error('INVALID_RPC_FRAME');
          const raw: unknown = JSON.parse(event.data);
          if (z.object({ channel: z.literal('pong') }).safeParse(raw).success) {
            this.lastMessage = Date.now();
            return;
          }
          const { data } = responseSchema.parse(raw);
          this.lastMessage = Date.now();
          if (data.id === 0) {
            if (
              data.response.type !== 'info' ||
              !z.object({ universe: z.array(z.unknown()) }).safeParse(data.response.payload).success
            )
              throw new Error('RPC_UNAVAILABLE');
            this.ready = true;
            if (this.handshake) clearTimeout(this.handshake);
            this.handshake = null;
            if (!this.heartbeat)
              this.heartbeat = setInterval(() => {
                if (!current() || Date.now() - this.lastMessage > 45_000) {
                  this.reset();
                  return;
                }
                try {
                  socket.send(JSON.stringify({ method: 'ping' }));
                } catch {
                  this.reset();
                }
              }, 20_000);
            return;
          }
          const pending = this.pending.get(data.id);
          if (!pending) return; // late/duplicate/unrelated reply
          this.pending.delete(data.id);
          pending.cleanup();
          if (data.response.type !== 'action')
            pending.reject(
              new Error(
                typeof data.response.payload === 'string' &&
                  /rate.?limit|too many requests/i.test(data.response.payload)
                  ? 'EXCHANGE_RATE_LIMITED'
                  : 'EXCHANGE_RESULT_UNKNOWN',
              ),
            );
          else pending.resolve(data.response.payload);
        } catch {
          this.reset();
        }
      });
      for (const event of ['error', 'close'])
        socket.addEventListener(event, () => {
          if (current()) this.reset();
        });
    } catch {
      this.reset();
    }
  }
  send(input: unknown, signal?: AbortSignal, onDispatch?: () => void): Promise<unknown> {
    assertWriteAccess(this.account);
    const body = executionEnvelopeSchema.parse(input);
    if (EXECUTION_PROFILE.trial) {
      return new BrowserIntentJournal()
        .verifyTrialAction(this.account!, body.action, body.nonce, body.expiresAfter, true)
        .then(() => this.sendVerified(body, signal, onDispatch));
    }
    return this.sendVerified(body, signal, onDispatch);
  }
  private sendVerified(
    body: z.infer<typeof executionEnvelopeSchema>,
    signal?: AbortSignal,
    onDispatch?: () => void,
  ) {
    const now = Date.now();
    if (
      Math.abs(body.nonce - now) > 120_000 ||
      !body.expiresAfter ||
      body.expiresAfter <= now ||
      body.expiresAfter - now > 120_000
    )
      throw new Error('INVALID_EXECUTION_EXPIRY');
    signal?.throwIfAborted();
    if (!this.available || this.pending.size >= 16)
      return Promise.reject(new Error('EXCHANGE_RESULT_UNKNOWN'));
    const id = ++this.nextId,
      socket = this.socket!;
    return new Promise((resolve, reject) => {
      const stop = () => this.reset();
      const timeout = setTimeout(stop, 10_000);
      const cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', stop);
      };
      this.pending.set(id, { resolve, reject, cleanup });
      signal?.addEventListener('abort', stop, { once: true });
      try {
        onDispatch?.();
        socket.send(
          JSON.stringify({ method: 'post', id, request: { type: 'action', payload: body } }),
        );
      } catch {
        this.reset();
      }
    });
  }
  private reset() {
    this.ready = false;
    this.generation++;
    this.retryAt = Date.now() + 5000;
    const socket = this.socket;
    this.socket = null;
    if (this.handshake) clearTimeout(this.handshake);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.handshake = this.heartbeat = null;
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(new Error('EXCHANGE_RESULT_UNKNOWN'));
    }
    this.pending.clear();
    try {
      socket?.close();
    } catch {
      /* already closed */
    }
  }
  close() {
    this.closed = true;
    this.reset();
  }
}
