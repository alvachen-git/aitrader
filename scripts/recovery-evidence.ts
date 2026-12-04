import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parsePublicInfoRequest } from '../packages/hyperliquid-adapter/src/schemas/public';
import { serializeReadOnlyWsMessage } from '../packages/hyperliquid-adapter/src/policy';
import { quoteSubscriptionSchema } from '../packages/hyperliquid-adapter/src/quotes/protocol';
export async function verifyRecoveryEvidence(root = 'docs/qa/s1-07/public-recovery') {
  const results = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name),
      m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    z.object({
      kind: z.literal('live-public-local-outage'),
      network: z.literal('mainnet'),
      result: z.enum(['PASS', 'FAIL']),
      file: z.literal('events.ndjson'),
      startedAtUtc: z.string().datetime(),
      completedAtUtc: z.string().datetime(),
      bytes: z.number(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      frames: z.number().nonnegative(),
      maxSockets: z.number().nonnegative(),
    }).parse(m);
    const raw = await readFile(join(dir, m.file));
    if (raw.length !== m.bytes || createHash('sha256').update(raw).digest('hex') !== m.sha256)
      throw new Error('Recovery evidence hash mismatch');
    let previous = Date.parse(m.startedAtUtc),
      offline: number | null = null,
      resumed: number | null = null,
      recovered = false,
      clean = false,
      initialFrames = 0,
      offlineDuration = 0;
    for (const line of raw.toString().trimEnd().split('\n')) {
      const e = JSON.parse(line);
      if (typeof e.atMs !== 'number' || e.atMs < previous || e.atMs > Date.parse(m.completedAtUtc))
        throw new Error('Recovery event clock');
      previous = e.atMs;
      if (e.kind === 'http_request') parsePublicInfoRequest(e.request);
      else if (e.kind === 'ws_out') {
        serializeReadOnlyWsMessage(e.message);
        if (e.message.method !== 'ping') quoteSubscriptionSchema.parse(e.message.subscription);
        if (offline !== null && resumed === null) throw new Error('Outgoing frames during outage');
      } else if (e.kind === 'socket') {
        if (e.endpoint !== 'wss://api.hyperliquid.xyz/ws') throw new Error('Unexpected endpoint');
      } else if (e.kind === 'initial_live') initialFrames = e.frames;
      else if (e.kind === 'offline_start') offline = e.atMs;
      else if (e.kind === 'offline_end') {
        const resumedAt: number = e.atMs;
        resumed = resumedAt;
        offlineDuration = resumedAt - (offline ?? resumedAt);
        if (offlineDuration < 30000 || e.durationMs < 30000)
          throw new Error('Outage shorter than 30 seconds');
      } else if (e.kind === 'recovered') {
        if (
          resumed === null ||
          e.frames <= initialFrames ||
          e.subscriptions !== 6 ||
          e.weight > 290
        )
          throw new Error('Unsupported recovery');
        recovered = true;
      } else if (e.kind === 'cleanup') clean = e.sockets === 0;
      else throw new Error('Unknown recovery event');
    }
    if (m.result === 'PASS' && (!initialFrames || !recovered || !clean || m.maxSockets > 1))
      throw new Error('Unsupported recovery PASS');
    results.push({
      directory: dir,
      result: m.result,
      offlineDurationMs: offlineDuration,
      recovered,
      clean,
      maxSockets: m.maxSockets,
      frames: m.frames,
    });
  }
  if (!results.length) throw new Error('No live recovery evidence');
  return results;
}
