import { verifyFixtureDirectory } from './fixture-integrity';
console.log(
  'Verified raw JSON, provenance, SHA-256 and public response schemas for ' +
    (await verifyFixtureDirectory()) +
    ' public samples.',
);
