import { expect, it } from 'vitest';
import { verifyObservations } from '../../scripts/observation-integrity';

it('replays hash-verified public WS observations and checks capability, estimates and recovery evidence offline', async () => {
  const runs = await verifyObservations();
  expect(
    runs.some((run) => run.result === 'PASS' && run.recovered && run.maxSubscriptions === 6),
  ).toBe(true);
});
