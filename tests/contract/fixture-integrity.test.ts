import { expect, it } from 'vitest';
import { verifyFixtureDirectory } from '../../scripts/fixture-integrity';
it('preserves the exact recorded public bytes and provenance without network access', async () => {
  expect(await verifyFixtureDirectory()).toBeGreaterThanOrEqual(15);
});
