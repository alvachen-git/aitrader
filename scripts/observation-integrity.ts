import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  decodePublicResponse,
  parsePublicInfoRequest,
  serializeReadOnlyWsMessage,
  decodeQuoteMessage,
  quoteSubscriptionSchema,
} from '../packages/hyperliquid-adapter/src';

const milliseconds = z.number().int().nonnegative();
const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('live-public-mainnet-ws'),
  network: z.literal('mainnet'),
  endpoints: z.tuple([
    z.literal('https://api.hyperliquid.xyz/info'),
    z.literal('wss://api.hyperliquid.xyz/ws'),
  ]),
  startedAtUtc: z.string().datetime(),
  completedAtUtc: z.string().datetime(),
  file: z.literal('events.ndjson'),
  bytes: z.number().int().positive(),
  lines: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  result: z.enum(['PASS', 'INCOMPLETE']),
  exercise: z.boolean(),
  liveMarkets: z.array(z.string()),
  socketLifecycleRecorded: z.boolean().optional(),
});
const eventSchema = z.looseObject({
  kind: z.enum(['http', 'ws', 'socket', 'socket_close', 'budget', 'session', 'summary']),
  recordedAtMs: milliseconds,
});

export async function verifyObservations(root = 'docs/qa/s1-03/observations') {
  const results = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, entry.name);
    const manifest = manifestSchema.parse(
      JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')),
    );
    const bytes = await readFile(join(directory, manifest.file));
    if (
      bytes.length !== manifest.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== manifest.sha256
    )
      throw new Error('Observation hash mismatch: ' + entry.name);
    const lines = bytes.toString('utf8').trimEnd().split('\n');
    if (lines.length !== manifest.lines) throw new Error('Observation line count mismatch');
    const activeSockets = new Set<number>();
    const live = new Set<string>();
    let previousAt = Date.parse(manifest.startedAtUtc);
    let forcedAt: number | null = null;
    let resumedAt: number | null = null;
    let recovered = false;
    let frames = 0;
    let http = 0;
    let maxSubscriptions = 0;
    let subscriptions = new Set<string>();
    let maxActualMinuteWeight = 0;
    const charges: { at: number; weight: number }[] = [];
    for (const line of lines) {
      const event = eventSchema.parse(JSON.parse(line));
      if (
        event.recordedAtMs < previousAt ||
        event.recordedAtMs > Date.parse(manifest.completedAtUtc)
      )
        throw new Error('Invalid observation clock');
      previousAt = event.recordedAtMs;
      if (event.kind === 'socket') {
        const { socketId, endpoint } = z
          .object({
            socketId: z.number().int(),
            endpoint: z.literal('wss://api.hyperliquid.xyz/ws'),
          })
          .parse(event);
        if (manifest.socketLifecycleRecorded && activeSockets.size)
          throw new Error('Overlapping owned sockets');
        activeSockets.add(socketId);
        subscriptions = new Set();
        void endpoint;
      } else if (event.kind === 'socket_close') {
        activeSockets.delete(z.number().int().parse(event.socketId));
        subscriptions.clear();
      } else if (event.kind === 'ws') {
        const message = z
          .object({ direction: z.enum(['in', 'out']), raw: z.string(), socketId: z.number().int() })
          .parse(event);
        if (manifest.socketLifecycleRecorded && !activeSockets.has(message.socketId))
          throw new Error('Frame from a closed socket');
        if (message.direction === 'in') {
          decodeQuoteMessage(message.raw);
          frames++;
          if (forcedAt !== null && resumedAt === null && event.recordedAtMs > forcedAt)
            throw new Error('Incoming frame during forced offline interval');
        } else {
          const raw: unknown = JSON.parse(message.raw);
          serializeReadOnlyWsMessage(raw);
          const outbound = z
            .object({
              method: z.enum(['ping', 'subscribe', 'unsubscribe']),
              subscription: z.unknown().optional(),
            })
            .parse(raw);
          if (outbound.method !== 'ping') {
            const key = JSON.stringify(quoteSubscriptionSchema.parse(outbound.subscription));
            if (outbound.method === 'subscribe') {
              if (subscriptions.has(key))
                throw new Error('Duplicate subscription on one connection');
              subscriptions.add(key);
            } else subscriptions.delete(key);
            maxSubscriptions = Math.max(maxSubscriptions, subscriptions.size);
            if (maxSubscriptions > 6) throw new Error('Too many quote subscriptions');
          }
        }
      } else if (event.kind === 'http') {
        z.literal('https://api.hyperliquid.xyz/info').parse(event.endpoint);
        z.literal(200).parse(event.status);
        const request = parsePublicInfoRequest(event.request);
        const raw = z.string().parse(event.raw);
        decodePublicResponse(request, JSON.parse(raw));
        http++;
      } else if (event.kind === 'session') {
        const detail = z.record(z.string(), z.unknown()).parse(event.detail);
        if (event.type === 'reconnect' && detail.reason === 'DIAGNOSTIC_DISCONNECT') {
          forcedAt = event.recordedAtMs;
          resumedAt = null;
        }
        if (
          event.type === 'state' &&
          detail.state === 'CONNECTING' &&
          forcedAt !== null &&
          resumedAt === null
        ) {
          resumedAt = event.recordedAtMs;
          if (resumedAt - forcedAt < 30_000)
            throw new Error('Forced disconnect shorter than 30 seconds');
        }
        if (event.type === 'state' && detail.state === 'LIVE') {
          live.add(z.string().parse(detail.coin));
          if (resumedAt !== null) recovered = true;
        }
      } else if (event.kind === 'summary' && event.book !== null) {
        const book = z
          .object({
            health: z.string(),
            shape: z.string(),
            estimateEligible: z.boolean(),
            mid: z.string().nullable(),
            spread: z.string().nullable(),
          })
          .parse(event.book);
        if (
          (book.health !== 'fresh' || book.shape !== 'two_sided' || event.connection !== 'LIVE') &&
          (book.estimateEligible || book.mid !== null || book.spread !== null)
        )
          throw new Error('Unsafe book-derived values in observation');
      } else if (event.kind === 'budget' && event.type === 'response') {
        const weight = z.number().nonnegative().parse(event.weight);
        charges.push({ at: event.recordedAtMs, weight });
        while (charges[0] && charges[0].at <= event.recordedAtMs - 60_000) charges.shift();
        maxActualMinuteWeight = Math.max(
          maxActualMinuteWeight,
          charges.reduce((sum, charge) => sum + charge.weight, 0),
        );
      }
    }
    if (manifest.socketLifecycleRecorded && activeSockets.size)
      throw new Error('Observation leaked an owned socket');
    if (manifest.result === 'PASS') {
      if (!live.size || manifest.liveMarkets.some((coin) => !live.has(coin)))
        throw new Error('Manifest LIVE claim unsupported');
      if (manifest.exercise && (live.size < 3 || !recovered))
        throw new Error('Missing market-switch/recovery evidence');
    }
    results.push({
      directory: entry.name,
      result: manifest.result,
      frames,
      http,
      maxSubscriptions,
      maxActualMinuteWeight,
      recovered,
    });
  }
  if (!results.length) throw new Error('No recorded WS observations');
  return results;
}
