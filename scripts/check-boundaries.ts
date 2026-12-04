import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectPackageBoundary, inspectSourceBoundary } from './lib/source-boundaries';

async function filesUnder(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (['node_modules', '.next', '.next-e2e', '.next-e2e-trial'].includes(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(path)));
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(path);
  }
  return files;
}
const violations: string[] = [];
const files = [...(await filesUnder('apps')), ...(await filesUnder('packages'))];
for (const file of files)
  violations.push(...inspectSourceBoundary(file, await readFile(file, 'utf8')));
for (const root of ['apps', 'packages'])
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    violations.push(
      ...inspectPackageBoundary(
        path,
        JSON.parse(await readFile(join(path, 'package.json'), 'utf8')),
      ),
    );
  }
if (violations.length) throw new Error(violations.join('\n'));
console.log(
  'Read-only / build-bound testnet-mainnet execution and ephemeral session signing boundaries passed for ' +
    files.length +
    ' production files.',
);
