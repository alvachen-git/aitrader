import { verifyRecoveryEvidence } from '../../scripts/recovery-evidence';
import { expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyTerminalRun } from '../../scripts/terminal-evidence';
const evidence = 'docs/qa/s1-07/observations/2026-11-30T06-41-30.377Z-5d2fbe9a';
it('verifies real browser public evidence and rejects hash tampering or unsupported duration claims', async () => {
  expect(await verifyTerminalRun(evidence)).toMatchObject({
    result: 'PASS',
    maxSockets: 1,
    maxSubscriptions: 6,
  });
  const temp = await mkdtemp(join(tmpdir(), 'stockperp-evidence-'));
  try {
    const bytes = await readFile(join(evidence, 'events.ndjson'));
    const manifest = JSON.parse(await readFile(join(evidence, 'manifest.json'), 'utf8'));
    await writeFile(join(temp, 'events.ndjson'), bytes);
    await writeFile(
      join(temp, 'manifest.json'),
      JSON.stringify({ ...manifest, requestedSeconds: 3600 }),
    );
    await expect(verifyTerminalRun(temp)).rejects.toThrow(/duration|PASS claim/);
    await writeFile(join(temp, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(join(temp, 'events.ndjson'), Buffer.concat([bytes, Buffer.from(' ')]));
    await expect(verifyTerminalRun(temp)).rejects.toThrow('hash mismatch');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

it('verifies the live local-outage recovery evidence separately from synthetic tests', async () => {
  expect(
    (await verifyRecoveryEvidence()).some(
      (run) => run.result === 'PASS' && run.offlineDurationMs >= 30000 && run.clean,
    ),
  ).toBe(true);
});
