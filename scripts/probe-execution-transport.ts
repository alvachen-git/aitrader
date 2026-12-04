/** Public read-only transport probe. Never accepts accounts, signatures, exchange actions or URLs. */
import { mkdir, writeFile } from 'node:fs/promises';
const socket = new WebSocket('wss://api.hyperliquid-testnet.xyz/ws');
let nextId = 0;
const pending = new Map<number, (data: unknown) => void>();
socket.addEventListener('message', (event) => {
  const raw = JSON.parse(String(event.data));
  if (raw.channel === 'post') pending.get(raw.data.id)?.(raw.data.response);
});
const guard = setTimeout(() => {
  socket.close();
  process.exitCode = 1;
}, 60_000);
try {
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('WS_UNAVAILABLE')), { once: true });
  });
  async function ws() {
    const id = ++nextId,
      start = performance.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('WS_TIMEOUT'));
      }, 8000);
      pending.set(id, (value) => {
        clearTimeout(timer);
        pending.delete(id);
        const data = value as { type: string };
        if (data.type !== 'info') reject(new Error('WS_PROTOCOL'));
        else resolve();
      });
      socket.send(
        JSON.stringify({
          method: 'post',
          id,
          request: { type: 'info', payload: { type: 'l2Book', coin: 'BTC' } },
        }),
      );
    });
    return performance.now() - start;
  }
  async function http() {
    const start = performance.now();
    const response = await fetch('https://api.hyperliquid-testnet.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'l2Book', coin: 'BTC' }),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error('HTTP_' + response.status);
    await response.json();
    return performance.now() - start;
  }
  const cold = { httpMs: await http(), wsMs: await ws() };
  const samples: { httpMs: number; wsMs: number }[] = [];
  for (let i = 0; i < 8; i++) {
    const row =
      i % 2
        ? { wsMs: await ws(), httpMs: await http() }
        : { httpMs: await http(), wsMs: await ws() };
    samples.push(row);
    console.log(JSON.stringify({ sample: i + 1, ...row }));
  }
  const report = {
    at: new Date().toISOString(),
    scope:
      'public testnet l2Book only; Node client; warm connections; no wallet or orders; not browser/order latency',
    cold,
    samples,
  };
  await mkdir('docs/qa/responsiveness-v2', { recursive: true });
  await writeFile(
    'docs/qa/responsiveness-v2/public-transport-probe.json',
    JSON.stringify(report, null, 2) + '\n',
  );
} finally {
  clearTimeout(guard);
  socket.close();
}
