import { mkdir, writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import {
  TestnetExecutionStream,
  TESTNET_EXECUTION_WS_URL,
} from '../packages/execution-client/src/execution-stream';
import { TestnetAccountTransport } from '../packages/execution-client/src/http';
import { ordersSchema } from '../packages/execution-client/src/trading-risk';
import { executionEventSchema } from '../packages/execution-domain/src';

// Explicitly read-only. The supplied address and all financial payloads remain in memory.
const account = process.env.STOCKPERP_PROBE_ACCOUNT ?? '0x' + '0'.repeat(40);
const startedAt = new Date().toISOString();
const transport = new TestnetAccountTransport(account);
let socket: WebSocket | null = null;
let connections = 0;
let invalidEvents = 0;
let snapshots = 0;
let syncs = 0;
const channels: Record<string, number> = {};
const liveConnections = new Set<number>();
const methods = new Set<string>();
const states: {
  phase: string;
  reason: string | null;
  acknowledgements: number;
  connection: number;
}[] = [];
const stream = new TestnetExecutionStream(
  account,
  async (signal) => {
    const responses = await Promise.all([
      transport.request({ type: 'frontendOpenOrders', user: account, dex: '' }, signal),
      transport.request({ type: 'frontendOpenOrders', user: account, dex: 'xyz' }, signal),
    ]);
    for (const response of responses) ordersSchema.parse(response.data);
    syncs++;
    return { value: null, complete: true };
  },
  (state) => {
    if (state.phase === 'live') liveConnections.add(connections);
    const next = {
      phase: state.phase,
      reason: state.reason,
      acknowledgements: state.acknowledgements,
      connection: connections,
    };
    if (JSON.stringify(states.at(-1)) !== JSON.stringify(next)) states.push(next);
  },
  (url) => {
    if (url !== TESTNET_EXECUTION_WS_URL) throw new Error('UNEXPECTED_ENDPOINT');
    connections++;
    socket = new WebSocket(url);
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      const frame = JSON.parse(String(data));
      if (!['subscribe', 'ping'].includes(frame.method)) throw new Error('WRITE_FORBIDDEN');
      methods.add(frame.method);
      send(data);
    };
    socket.addEventListener('message', (event) => {
      try {
        const frame = JSON.parse(String(event.data));
        const channel = String(frame.channel);
        channels[channel] = (channels[channel] ?? 0) + 1;
        if (['orderUpdates', 'userFills'].includes(channel)) {
          if (!executionEventSchema.safeParse(frame).success) invalidEvents++;
          if (channel === 'userFills' && frame.data.isSnapshot === true) snapshots++;
        }
      } catch {
        invalidEvents++;
      }
    });
    return socket;
  },
);
stream.start();
const interrupt = setTimeout(() => socket?.close(), 20_000);
await new Promise((resolve) => setTimeout(resolve, 65_000));
clearTimeout(interrupt);
stream.close();
const result = {
  startedAt,
  finishedAt: new Date().toISOString(),
  durationSeconds: 65,
  network: 'testnet',
  accountRedacted: true,
  financialPayloadsRetained: false,
  writes: 0,
  methods: [...methods],
  channels,
  snapshots,
  invalidEvents,
  syncs,
  connections,
  liveConnections: [...liveConnections],
  states,
  pass: liveConnections.size >= 2 && snapshots >= 2 && syncs >= 3 && invalidEvents === 0,
};
await mkdir('docs/qa/s2/realtime', { recursive: true });
await writeFile(
  'docs/qa/s2/realtime/live-readonly.json',
  await format(JSON.stringify(result), { parser: 'json' }),
);
console.log(JSON.stringify(result));
if (!result.pass) process.exitCode = 1;
