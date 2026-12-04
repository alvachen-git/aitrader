import { expect, it } from 'vitest';
import { verifyAccountEvidence } from '../../scripts/account-evidence';
it('verifies recorded zero-address HTTP/WS shapes without calling them real-wallet acceptance', async () => {
  const result = await verifyAccountEvidence();
  expect(result.length).toBeGreaterThan(0);
  expect(
    result.every((r) => r.result === 'SHAPES_VERIFIED' && r.realWalletAcceptance === 'NOT_RUN'),
  ).toBe(true);
});
