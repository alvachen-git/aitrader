import { createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import { expect, type Page, type WebSocketRoute } from '@playwright/test';
import { signSynthetic, syntheticAddress } from './signing';

/** Synthetic phone/relay, exercising the actual pinned SDK and encrypted handshake.
 * Predictable keys are installed only by Playwright, never in production code.
 */
export async function mockSigningRelay(
  page: Page,
  mode: 'approve' | 'reject' | 'wait' = 'approve',
  answers: ('approve' | 'reject' | 'wait')[] = ['approve'],
) {
  await page.addInitScript(() => {
    if (location.pathname !== '/wallet/binance') return;
    crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
      if (array) new Uint8Array(array.buffer, array.byteOffset, array.byteLength).fill(7);
      return array;
    };
  });
  const key = Buffer.alloc(32, 7),
    iv = Buffer.alloc(16, 7);
  let current: { socket: WebSocketRoute; topic: string } | null = null;
  const methods: string[] = [];
  const sockets: WebSocketRoute[] = [],
    closed = new Set<WebSocketRoute>();
  const send = (socket: WebSocketRoute, topic: string, data: unknown) => {
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
    const hmac = createHmac('sha256', key)
      .update(Buffer.concat([encrypted, iv]))
      .digest('hex');
    socket.send(
      JSON.stringify({
        topic,
        type: 'pub',
        payload: JSON.stringify({ data: encrypted.toString('hex'), iv: iv.toString('hex'), hmac }),
      }),
    );
  };
  await page.routeWebSocket(/wss:\/\/nbstream\.[^/]+\/wallet-connector/, (socket) => {
    sockets.push(socket);
    socket.onClose(() => closed.add(socket));
    socket.onMessage((raw) => {
      const wire = JSON.parse(String(raw));
      if (wire.type !== 'pub') return;
      const payload = JSON.parse(wire.payload);
      const decipher = createDecipheriv('aes-256-cbc', key, Buffer.from(payload.iv, 'hex'));
      const message = JSON.parse(
        Buffer.concat([
          decipher.update(Buffer.from(payload.data, 'hex')),
          decipher.final(),
        ]).toString(),
      );
      methods.push(message.method);
      expect(['wc_sessionRequest', 'wc_sessionUpdate', 'eth_signTypedData_v4']).toContain(
        message.method,
      );
      if (message.method === 'wc_sessionRequest') {
        expect(message.params[0].chainId).toBe(1);
        current = { socket, topic: message.params[0].peerId };
        const answer = answers.shift() ?? 'wait';
        if (answer !== 'wait')
          send(socket, current.topic, {
            id: message.id,
            jsonrpc: '2.0',
            result: {
              approved: answer === 'approve',
              chainId: 1,
              accounts: [syntheticAddress],
              peerId: 'synthetic-phone',
              peerMeta: {
                name: 'Synthetic phone',
                url: 'https://example.test',
                icons: [],
                description: 'test fixture',
              },
            },
          });
      } else if (message.method === 'eth_signTypedData_v4') {
        expect(message.params[0].toLowerCase()).toBe(syntheticAddress);
        const data = JSON.parse(message.params[1]);
        expect(['StockPerp Wallet Check', 'HyperliquidSignTransaction']).toContain(
          data.domain.name,
        );
        expect(data.domain.chainId).toBe(1);
        if (mode === 'reject')
          send(socket, current!.topic, {
            id: message.id,
            jsonrpc: '2.0',
            error: { code: 4001, message: 'Synthetic rejection' },
          });
        else if (mode === 'approve')
          void signSynthetic(message.params[1]).then((result) =>
            send(socket, current!.topic, { id: message.id, jsonrpc: '2.0', result }),
          );
      } else expect(message.params[0].approved).toBe(false);
    });
  });
  return {
    methods,
    sockets,
    closed,
    update(accounts: string[], approved = true) {
      if (!current) throw new Error('No synthetic session');
      send(current.socket, current.topic, {
        id: Date.now(),
        jsonrpc: '2.0',
        method: 'wc_sessionUpdate',
        params: [{ approved, chainId: 1, accounts }],
      });
    },
  };
}
