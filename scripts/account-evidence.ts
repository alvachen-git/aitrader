import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  decodeAccountResponse,
  parseAccountRequest,
} from '../packages/hyperliquid-adapter/src/account/schema';
import {
  decodeAccountMessage,
  accountSubscriptionSchema,
} from '../packages/hyperliquid-adapter/src/account/protocol';
import { serializeReadOnlyWsMessage } from '../packages/hyperliquid-adapter/src/policy';

const zero = '0x' + '0'.repeat(40);
const manifestSchema = z.object({
  kind: z.literal('documented-zero-address-probe'),
  network: z.literal('mainnet'),
  address: z.literal(zero),
  file: z.literal('events.ndjson'),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  result: z.literal('OBSERVED'),
  startedAtUtc: z.string().datetime(),
  completedAtUtc: z.string().datetime(),
});
export async function verifyAccountEvidence() {
  const root = 'docs/qa/s1-04/zero-address';
  const result = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = manifestSchema.parse(
      JSON.parse(await readFile(root + '/' + entry.name + '/manifest.json', 'utf8')),
    );
    const bytes = await readFile(root + '/' + entry.name + '/' + manifest.file);
    if (
      bytes.length !== manifest.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== manifest.sha256
    )
      throw new Error('Account probe hash mismatch');
    let http = 0,
      ws = 0;
    const sourceTypes = new Set<string>();
    const subscriptions = new Set<string>();
    let maxSubscriptions = 0;
    for (const line of bytes.toString().trimEnd().split('\n')) {
      const event = z
        .looseObject({ kind: z.enum(['http', 'ws', 'summary']) })
        .parse(JSON.parse(line));
      if (event.kind === 'http') {
        z.literal('https://api.hyperliquid.xyz/info').parse(event.endpoint);
        z.literal(200).parse(event.status);
        const request = parseAccountRequest(event.request);
        if (request.user !== zero) throw new Error('Unexpected private account evidence');
        decodeAccountResponse(request, JSON.parse(z.string().parse(event.rawText)));
        http++;
        sourceTypes.add(request.type + ('dex' in request ? ':' + request.dex : ''));
      } else if (event.kind === 'ws') {
        const raw = z.string().parse(event.raw);
        if (event.direction === 'in') {
          const message = decodeAccountMessage(raw);
          if ('user' in message && message.user !== zero) throw new Error('Wrong WS account');
          ws++;
        } else if (event.direction === 'out') {
          serializeReadOnlyWsMessage(JSON.parse(raw));
          const message = JSON.parse(raw);
          if (message.method !== 'ping') {
            const subscription = accountSubscriptionSchema.parse(message.subscription);
            if (subscription.user !== zero) throw new Error('Wrong subscription account');
            const key = JSON.stringify(subscription);
            if (message.method === 'subscribe') {
              if (subscriptions.has(key)) throw new Error('Duplicate account subscription');
              subscriptions.add(key);
            } else subscriptions.delete(key);
            maxSubscriptions = Math.max(maxSubscriptions, subscriptions.size);
          }
        } else throw new Error('Invalid probe direction');
      }
    }
    if (http !== 7 || sourceTypes.size !== 7 || ws === 0 || subscriptions.size)
      throw new Error('Incomplete account shape probe');
    result.push({
      directory: entry.name,
      http,
      ws,
      maxSubscriptions,
      result: 'SHAPES_VERIFIED',
      realWalletAcceptance: 'NOT_RUN',
    });
  }
  if (!result.length) throw new Error('No account shape evidence');
  return result;
}
