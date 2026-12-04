import { readFile } from 'node:fs/promises';
import type { TestnetSnapshot } from '../../packages/execution-client/src/registry';
export const captureRoots = [
  'docs/qa/s2-readiness/testnet-public/2026-11-30T10-04-37.045Z',
  'docs/qa/s2-readiness/testnet-public/2026-11-30T10-05-56.469Z',
];
export async function loadTestnetCaptures() {
  const captures: { snapshot: TestnetSnapshot; path: string; bytes: number; sha256: string }[] = [];
  for (const root of captureRoots) {
    const manifest = JSON.parse(await readFile(root + '/manifest.json', 'utf8'));
    for (const item of manifest.requests)
      captures.push({
        path: root + '/' + item.file,
        bytes: item.bytes,
        sha256: item.sha256,
        snapshot: {
          network: 'testnet',
          endpoint: manifest.endpoint,
          request: item.request,
          // Second capture records only batch start; use that lower bound without editing raw evidence.
          startedAtMs: Date.parse(item.startedAtUtc ?? manifest.startedAtUtc),
          receivedAtMs: Date.parse(item.receivedAtUtc),
          data: JSON.parse(await readFile(root + '/' + item.file, 'utf8')),
        },
      });
  }
  return captures;
}
export async function testnetMetadata() {
  return (await loadTestnetCaptures())
    .map((item) => item.snapshot)
    .filter((item) => item.request.type !== 'l2Book');
}
