import { verifyObservations } from './observation-integrity';
console.log(JSON.stringify(await verifyObservations(), null, 2));
