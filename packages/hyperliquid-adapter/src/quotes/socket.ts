import { S1_ENVIRONMENT } from '@stockperp/domain';
import { serializeReadOnlyWsMessage, ReadOnlyViolation } from '../policy';
import { quoteSubscriptionSchema } from './protocol';
import { accountSubscriptionSchema } from '../account/protocol';

export type SocketTrace = { direction: 'in' | 'out'; raw: string; receivedAtMs: number };
export type SocketHandlers = {
  open(): void;
  message(raw: string): void;
  close(): void;
  error(): void;
};
export type QuoteSocket = { send(input: unknown): void; close(): void };
export type QuoteSocketFactory = (handlers: SocketHandlers) => QuoteSocket;
export type NativeSocket = Pick<
  WebSocket,
  'readyState' | 'send' | 'close' | 'addEventListener' | 'removeEventListener'
>;

/** The only production WS constructor. Separate public/account capability factories; fixed URL. */
function guardedSocketFactory(
  scope: 'public' | 'account',
  options: {
    createSocket?: (url: typeof S1_ENVIRONMENT.websocketUrl) => NativeSocket;
    trace?: (event: SocketTrace) => void;
  } = {},
): QuoteSocketFactory {
  return (handlers) => {
    const socket = (options.createSocket ?? ((url) => new WebSocket(url)))(
      S1_ENVIRONMENT.websocketUrl,
    );
    let disposed = false;
    const onOpen = () => {
      if (!disposed) handlers.open();
    };
    const onClose = () => {
      if (!disposed) handlers.close();
    };
    const onError = () => {
      if (!disposed) handlers.error();
    };
    const onMessage = (event: MessageEvent) => {
      if (disposed) return;
      if (
        typeof event.data !== 'string' ||
        new TextEncoder().encode(event.data).length > 1024 * 1024
      ) {
        handlers.error();
        return;
      }
      options.trace?.({ direction: 'in', raw: event.data, receivedAtMs: Date.now() });
      handlers.message(event.data);
    };
    socket.addEventListener('open', onOpen);
    socket.addEventListener('close', onClose);
    socket.addEventListener('error', onError);
    socket.addEventListener('message', onMessage);
    return {
      send(input: unknown) {
        const raw = serializeReadOnlyWsMessage(input);
        const parsed: { method: string; subscription?: unknown } = JSON.parse(raw);
        if (
          parsed.method !== 'ping' &&
          !(scope === 'public' ? quoteSubscriptionSchema : accountSubscriptionSchema).safeParse(
            parsed.subscription,
          ).success
        )
          throw new ReadOnlyViolation('Subscription is outside this socket capability.');
        if (disposed || socket.readyState !== 1) throw new Error('WS_NOT_OPEN');
        socket.send(raw);
        options.trace?.({ direction: 'out', raw, receivedAtMs: Date.now() });
      },
      close() {
        if (disposed) return;
        disposed = true;
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('close', onClose);
        socket.removeEventListener('error', onError);
        socket.removeEventListener('message', onMessage);
        socket.close();
      },
    };
  };
}

export function createQuoteSocketFactory(options: Parameters<typeof guardedSocketFactory>[1] = {}) {
  return guardedSocketFactory('public', options);
}
export function createAccountSocketFactory(
  options: Parameters<typeof guardedSocketFactory>[1] = {},
) {
  return guardedSocketFactory('account', options);
}
