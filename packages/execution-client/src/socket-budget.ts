import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
/** Origin-wide testnet WS admission. Other sites/devices sharing an IP are outside this ledger. */
type Lease = { id: string; until: number; subscriptions: string[]; users: string[] };
type State = {
  leases: Lease[];
  connects: number[];
  messages: number[];
  posts: { key: string; until: number }[];
};
const empty = (): State => ({ leases: [], connects: [], messages: [], posts: [] });
export type SocketBudgetCommand =
  | { type: 'connect'; id: string }
  | { type: 'renew'; id: string }
  | { type: 'close'; id: string }
  | { type: 'reply'; id: string; requestId: number }
  | {
      type: 'send';
      id: string;
      message: { method?: string; id?: number; subscription?: { user?: string } };
    };
/** Limits leave room below the documented 10 / 30 / 2000 / 100 ceilings. */
export function socketAdmission(input: State, command: SocketBudgetCommand, now: number): State {
  const state: State = {
    leases: input.leases
      .filter((l) => l.until > now)
      .map((l) => ({ ...l, subscriptions: [...l.subscriptions], users: [...l.users] })),
    connects: input.connects.filter((t) => t > now - 60_000),
    messages: input.messages.filter((t) => t > now - 60_000),
    posts: input.posts.filter((p) => p.until > now),
  };
  const lease = state.leases.find((l) => l.id === command.id);
  if (command.type === 'close') {
    state.leases = state.leases.filter((l) => l.id !== command.id);
    return state;
  }
  if (command.type === 'reply') {
    state.posts = state.posts.filter((p) => p.key !== `${command.id}:${command.requestId}`);
    return state;
  }
  if (command.type === 'connect') {
    if (lease || state.leases.length >= 8 || state.connects.length >= 24)
      throw new Error('WS_CONNECTION_BUDGET');
    state.connects.push(now);
    state.leases.push({ id: command.id, until: now + 45_000, subscriptions: [], users: [] });
    return state;
  }
  if (!lease) throw new Error('WS_LEASE_EXPIRED');
  lease.until = now + 45_000;
  if (command.type === 'renew') return state;
  if (state.messages.length >= 1800) throw new Error('WS_MESSAGE_BUDGET');
  const message = command.message;
  if (message.method === 'post') {
    if (
      !Number.isSafeInteger(message.id) ||
      state.posts.length >= 80 ||
      state.posts.some((p) => p.key === `${command.id}:${message.id}`)
    )
      throw new Error('WS_POST_BUDGET');
    // A close cannot prove that a POST stopped on the server. Keep its short tombstone.
    state.posts.push({ key: `${command.id}:${message.id}`, until: now + 15_000 });
  }
  if (message.method === 'subscribe') {
    const key = JSON.stringify(message.subscription);
    if (lease.subscriptions.includes(key)) throw new Error('WS_DUPLICATE_SUBSCRIPTION');
    if (state.leases.reduce((n, l) => n + l.subscriptions.length, 0) >= 900)
      throw new Error('WS_SUBSCRIPTION_BUDGET');
    const user = message.subscription?.user?.toLowerCase();
    const users = new Set(state.leases.flatMap((l) => l.users));
    if (user && !users.has(user) && users.size >= 8) throw new Error('WS_USER_BUDGET');
    lease.subscriptions.push(key);
    if (user && !lease.users.includes(user)) lease.users.push(user);
  }
  state.messages.push(now);
  return state;
}
function update(command: SocketBudgetCommand): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(`stockperp-${EXECUTION_PROFILE.network}-sockets-v1`, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('budget');
    open.onerror = () => reject(new Error('WS_BUDGET_STORAGE'));
    open.onblocked = () => reject(new Error('WS_BUDGET_STORAGE'));
    open.onsuccess = () => {
      const db = open.result,
        tx = db.transaction('budget', 'readwrite'),
        store = tx.objectStore('budget'),
        get = store.get('shared');
      let failure: unknown;
      get.onsuccess = () => {
        try {
          store.put(
            socketAdmission((get.result as State | undefined) ?? empty(), command, Date.now()),
            'shared',
          );
        } catch (e) {
          failure = e;
          tx.abort();
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        reject(failure ?? new Error('WS_BUDGET_STORAGE'));
      };
    };
  });
}
/** Adapter preserves WebSocket events while gating every actual connect/send across tabs.
 * The command is never retried. If admission fails after a caller enters send, it is unknown.
 */
export function createBudgetedSocket(url: string): WebSocket {
  if (url !== EXECUTION_PROFILE.wsUrl) throw new Error('WS_NETWORK_MISMATCH');
  const events = new EventTarget(),
    id = crypto.randomUUID();
  let socket: WebSocket | null = null,
    readyState = 0,
    closed = false,
    timer: ReturnType<typeof setInterval> | null = null;
  let chain = Promise.resolve();
  const close = () => {
    if (closed) return;
    closed = true;
    readyState = 3;
    if (timer) clearInterval(timer);
    timer = null;
    socket?.close();
    void update({ type: 'close', id }).catch(() => undefined);
    events.dispatchEvent(new Event('close'));
  };
  const adapter = {
    get readyState() {
      return readyState;
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    close,
    send(data: string) {
      if (closed || readyState !== 1) throw new Error('WS_NOT_OPEN');
      // Preserve order of subscriptions/POSTs, check close/expiry again after durable admission.
      chain = chain
        .then(async () => {
          if (closed) return;
          const message = JSON.parse(data) as Extract<
            SocketBudgetCommand,
            { type: 'send' }
          >['message'] & { request?: { payload?: { expiresAfter?: number } } };
          await update({ type: 'send', id, message });
          if (closed) return;
          if (
            message.request?.payload?.expiresAfter !== undefined &&
            message.request.payload.expiresAfter <= Date.now()
          )
            throw new Error('INVALID_EXECUTION_EXPIRY');
          socket!.send(data);
        })
        .catch(() => close());
    },
  };
  void update({ type: 'connect', id })
    .then(() => {
      if (closed) {
        void update({ type: 'close', id }).catch(() => undefined);
        return;
      }
      socket = new WebSocket(url);
      socket.addEventListener('open', () => {
        if (closed) return;
        readyState = 1;
        events.dispatchEvent(new Event('open'));
      });
      socket.addEventListener('message', (event) => {
        if (closed) return;
        try {
          const frame = JSON.parse(String(event.data)) as {
            channel?: string;
            data?: { id?: number };
          };
          if (frame.channel === 'post' && Number.isSafeInteger(frame.data?.id))
            void update({ type: 'reply', id, requestId: frame.data!.id! }).catch(() => close());
        } catch {
          /* consumer validates frame */
        }
        events.dispatchEvent(new MessageEvent('message', { data: event.data }));
      });
      socket.addEventListener('close', close);
      socket.addEventListener('error', close);
      timer = setInterval(() => {
        void update({ type: 'renew', id }).catch(() => close());
      }, 15_000);
    })
    .catch(() => close());
  return adapter as unknown as WebSocket;
}
