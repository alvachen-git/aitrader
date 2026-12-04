import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  parsePublicInfoRequest,
  decodePublicResponse,
} from '../packages/hyperliquid-adapter/src/schemas/public';
import {
  decodeQuoteMessage,
  quoteSubscriptionSchema,
} from '../packages/hyperliquid-adapter/src/quotes/protocol';
import { serializeReadOnlyWsMessage } from '../packages/hyperliquid-adapter/src/policy';

export const resourceLimits = {
  heapRatio: 1.5,
  heapAllowanceBytes: 10 * 1024 * 1024,
  nodeAllowance: 300,
  listenerAllowance: 200,
  maxSampleGapMs: 15_000,
};
const sampleSchema = z.object({
  kind: z.literal('sample'),
  atMs: z.number(),
  elapsedMs: z.number(),
  state: z.string(),
  coin: z.string(),
  weight: z.number(),
  requests: z.number(),
  retries: z.number(),
  generation: z.number(),
  reconnects: z.number(),
  invalidFrames: z.number(),
  timers: z.number(),
  quoteSubscriptions: z.number(),
  accountSubscriptions: z.number(),
  bookAgeMs: z.number().nullable(),
  bookHealth: z.string(),
  contextAgeMs: z.number().nullable(),
  depthVisible: z.boolean(),
  heapBytes: z.number(),
  nodes: z.number(),
  listeners: z.number(),
  collected: z.boolean(),
  sockets: z.number(),
  subscriptionCount: z.number(),
});
export type TerminalSample = z.infer<typeof sampleSchema>;
export function assessTerminalSamples(
  samples: TerminalSample[],
  requiredSeconds: number,
  connected = false,
) {
  const last = samples.at(-1),
    first = samples[0];
  const issues: string[] = [];
  if (!first || !last || last.elapsedMs - first.elapsedMs < requiredSeconds * 1000)
    issues.push('DURATION_SHORT');
  if (
    samples.some((s, i) => i > 0 && s.atMs - samples[i - 1]!.atMs > resourceLimits.maxSampleGapMs)
  )
    issues.push('OBSERVATION_GAP');
  if (!samples.some((s) => s.state === 'Live')) issues.push('NO_LIVE_DATA');
  if (samples.some((s) => s.weight > 290)) issues.push('BUDGET_EXCEEDED');
  if (
    samples.some(
      (s) =>
        s.quoteSubscriptions > 6 ||
        (connected ? s.accountSubscriptions > 6 : s.accountSubscriptions !== 0) ||
        s.subscriptionCount > (connected ? 12 : 6) ||
        s.sockets > (connected ? 2 : 1),
    )
  )
    issues.push('RESOURCE_SCOPE_EXCEEDED');
  if (samples.some((s) => s.invalidFrames > 0)) issues.push('INVALID_FRAMES');
  if (
    samples.some(
      (s) =>
        s.depthVisible &&
        (s.state !== 'Live' ||
          s.bookHealth !== 'fresh' ||
          s.bookAgeMs === null ||
          s.bookAgeMs > 5000),
    )
  )
    issues.push('STALE_ESTIMATE');
  const gc = samples.filter((s) => s.collected && s.elapsedMs >= 290_000);
  const baseline = gc[0],
    tail = gc.slice(-3);
  const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
  let memory: { baselineBytes: number; finalMedianBytes: number; allowedBytes: number } | null =
    null;
  if (requiredSeconds >= 3600) {
    if (!baseline || gc.length < 10) issues.push('RESOURCE_SAMPLES_MISSING');
    else {
      const endHeap = median(tail.map((s) => s.heapBytes));
      const limit = Math.max(
        baseline.heapBytes * resourceLimits.heapRatio,
        baseline.heapBytes + resourceLimits.heapAllowanceBytes,
      );
      memory = {
        baselineBytes: baseline.heapBytes,
        finalMedianBytes: endHeap,
        allowedBytes: limit,
      };
      if (
        endHeap > limit ||
        median(tail.map((s) => s.nodes)) > baseline.nodes + resourceLimits.nodeAllowance ||
        median(tail.map((s) => s.listeners)) > baseline.listeners + resourceLimits.listenerAllowance
      )
        issues.push('RESOURCE_GROWTH_REVIEW');
    }
  }
  const max = (fn: (s: TerminalSample) => number) => Math.max(0, ...samples.map(fn));
  return {
    issues,
    samples: samples.length,
    durationMs: last && first ? last.elapsedMs - first.elapsedMs : 0,
    liveSamples: samples.filter((s) => s.state === 'Live').length,
    staleBookSamples: samples.filter((s) => s.bookHealth === 'stale').length,
    states: Object.fromEntries(
      [...new Set(samples.map((s) => s.state))].map((state) => [
        state,
        samples.filter((s) => s.state === state).length,
      ]),
    ),
    coins: [...new Set(samples.map((s) => s.coin))],
    maxWeight: max((s) => s.weight),
    maxSockets: max((s) => s.sockets),
    maxSubscriptions: max((s) => s.subscriptionCount),
    maxTimers: max((s) => s.timers),
    reconnects: last?.reconnects ?? 0,
    requests: last?.requests ?? 0,
    retries: last?.retries ?? 0,
    memory,
  };
}
export async function verifyTerminalRun(directory: string) {
  const m = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  z.object({
    kind: z.enum(['live-public-terminal-browser', 'synthetic-connected-terminal-browser']),
    schemaVersion: z.literal(1),
    result: z.enum(['PASS', 'FAIL', 'INCOMPLETE']),
    requestedSeconds: z.number().int().min(15).max(7200),
    file: z.literal('events.ndjson'),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number(),
    startedAtUtc: z.string().datetime(),
    completedAtUtc: z.string().datetime(),
    sourceFiles: z.array(z.object({ path: z.string(), sha256: z.string() })),
  }).parse(m);
  const data = await readFile(join(directory, m.file));
  if (data.length !== m.bytes || createHash('sha256').update(data).digest('hex') !== m.sha256)
    throw new Error('Terminal evidence hash mismatch');
  const rows = data
    .toString()
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  const sockets = new Map<string, Set<string>>();
  let invalid = 0,
    closed = false,
    previous = Date.parse(m.startedAtUtc);
  const samples: TerminalSample[] = [];
  for (const row of rows) {
    if (
      typeof row.atMs !== 'number' ||
      row.atMs < previous ||
      row.atMs > Date.parse(m.completedAtUtc)
    )
      throw new Error('Invalid event time');
    previous = row.atMs;
    if (row.kind === 'socket_open') {
      if (row.url !== 'wss://api.hyperliquid.xyz/ws' || sockets.has(row.id))
        throw new Error('Invalid socket');
      sockets.set(row.id, new Set());
    } else if (row.kind === 'socket_close') sockets.delete(row.id);
    else if (row.kind === 'ws_out') {
      serializeReadOnlyWsMessage(row.message);
      if (row.message.method !== 'ping') {
        const sub = quoteSubscriptionSchema.parse(row.message.subscription),
          key = JSON.stringify(sub),
          subs = sockets.get(row.id);
        if (!subs) throw new Error('Unknown socket');
        if (row.message.method === 'subscribe') {
          if (subs.has(key)) throw new Error('Duplicate subscription');
          subs.add(key);
        } else subs.delete(key);
      }
    } else if (row.kind === 'ws_sample') decodeQuoteMessage(JSON.stringify(row.message));
    else if (row.kind === 'http') {
      const q = parsePublicInfoRequest(row.request);
      if (row.status === 200) decodePublicResponse(q, row.data);
    } else if (row.kind === 'sample') samples.push(sampleSchema.parse(row));
    else if (row.kind === 'error') invalid++;
    else if (row.kind === 'cleanup') {
      closed = row.sockets === 0 && row.subscriptions === 0;
      if (m.kind === 'synthetic-connected-terminal-browser')
        z.array(z.enum(['eth_requestAccounts', 'eth_accounts', 'eth_chainId']))
          .min(1)
          .parse(row.walletMethods);
    } else if (!['start', 'selection', 'http_request', 'http_failure'].includes(row.kind))
      throw new Error('Unknown evidence event');
  }
  const assessment = assessTerminalSamples(
    samples,
    m.requestedSeconds,
    m.kind === 'synthetic-connected-terminal-browser',
  );
  const firstSample = samples[0],
    lastSample = samples.at(-1);
  if (
    m.result === 'PASS' &&
    (!firstSample ||
      !lastSample ||
      lastSample.atMs - firstSample.atMs < m.requestedSeconds * 1000 ||
      Math.abs(lastSample.atMs - firstSample.atMs - assessment.durationMs) > 1500)
  )
    throw new Error('Wall clock does not support the observation duration');
  if (m.result === 'PASS' && (assessment.issues.length || invalid || !closed || sockets.size))
    throw new Error('Unsupported terminal PASS claim');
  if (JSON.stringify(assessment) !== JSON.stringify(m.assessment))
    throw new Error('Assessment does not match captured data');
  return { directory, result: m.result, ...assessment };
}
export async function verifyTerminalEvidence(root = 'docs/qa/s1-07/observations') {
  const entries = await readdir(root, { withFileTypes: true });
  const results = [];
  for (const entry of entries)
    if (entry.isDirectory()) results.push(await verifyTerminalRun(join(root, entry.name)));
  if (!results.length) throw new Error('No terminal browser observations');
  return results;
}
