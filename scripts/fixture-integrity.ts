import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  parsePublicInfoRequest,
  decodePublicResponse,
  MarketRegistry,
  type RegistrySource,
} from '../packages/hyperliquid-adapter/src';

const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('live-public-mainnet'),
  expectedRequests: z.number().int().positive(),
  records: z.array(
    z.object({
      file: z.string().regex(/^[0-9]{2}-[A-Za-z0-9]+\.json$/),
      origin: z.literal('live-public-mainnet'),
      network: z.literal('mainnet'),
      endpoint: z.literal('https://api.hyperliquid.xyz/info'),
      method: z.literal('POST'),
      status: z.literal(200),
      bytes: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      startedAtUtc: z.string().datetime(),
      receivedAtUtc: z.string().datetime(),
      request: z.unknown(),
    }),
  ),
  failures: z.array(z.unknown()).length(0),
});

/** Validate provenance before decoding; no network requests or mutation of evidence. */
export async function readVerifiedPublicCapture(directory: string) {
  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')) as unknown,
  );
  if (manifest.records.length !== manifest.expectedRequests)
    throw new Error('Incomplete capture: ' + directory);
  const names = new Set<string>();
  const records = [];
  for (const record of manifest.records) {
    if (names.has(record.file)) throw new Error('Duplicate sample filename');
    names.add(record.file);
    const request = parsePublicInfoRequest(record.request);
    const bytes = await readFile(join(directory, record.file));
    if (
      bytes.length !== record.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== record.sha256
    )
      throw new Error('Sample hash mismatch: ' + record.file);
    const raw: unknown = JSON.parse(bytes.toString('utf8'));
    if (Date.parse(record.receivedAtUtc) < Date.parse(record.startedAtUtc))
      throw new Error('Invalid capture times');
    records.push({ ...record, request, raw, response: decodePublicResponse(request, raw) });
  }
  return records;
}

export async function registryFromCapture(directory: string) {
  const records = await readVerifiedPublicCapture(directory);
  const dexs = records.filter((record) => record.response.type === 'perpDexs');
  const spot = records.filter((record) => record.response.type === 'spotMeta');
  if (
    dexs.length !== 1 ||
    dexs[0]?.response.type !== 'perpDexs' ||
    spot.length !== 1 ||
    spot[0]?.response.type !== 'spotMeta'
  )
    throw new Error('Capture needs exactly one perpDexs and spotMeta response.');
  const sources: RegistrySource[] = [];
  for (const record of records) {
    if (record.response.type === 'metaAndAssetCtxs' && record.request.type === 'metaAndAssetCtxs')
      sources.push({
        dex: record.request.dex,
        receivedAtMs: Date.parse(record.receivedAtUtc),
        response: record.response,
      });
  }
  return {
    registry: await MarketRegistry.create({
      perpDexs: dexs[0].response,
      spotMeta: spot[0].response,
      sources,
    }),
    records,
  };
}

/** Offline integrity + runtime schema validation; not a market availability assertion. */
export async function verifyFixtureDirectory(root = 'tests/fixtures/public'): Promise<number> {
  const runs = (await readdir(root, { withFileTypes: true })).filter((entry) =>
    entry.isDirectory(),
  );
  if (!runs.length)
    throw new Error('No recorded public samples. Run ./pnpmw capture:public explicitly.');
  let count = 0;
  for (const run of runs) count += (await readVerifiedPublicCapture(join(root, run.name))).length;
  return count;
}
