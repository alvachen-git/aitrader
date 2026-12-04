import { verifyRecoveryEvidence } from './recovery-evidence';
import { verifyTerminalEvidence } from './terminal-evidence';
console.log(
  JSON.stringify(
    {
      public: await verifyTerminalEvidence(),
      publicRecovery: await verifyRecoveryEvidence(),
      syntheticConnected: await verifyTerminalEvidence('docs/qa/s1-07/connected'),
    },
    null,
    2,
  ),
);
