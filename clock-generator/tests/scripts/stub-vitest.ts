import fs from 'fs';
import path from 'path';

/**
 * Puts a stub of the `vitest/node` that scripts/blast/blast.slot.mjs imports beside a test's stub of the `vitest` command, in the same
 * node_modules (npm installs it in the engine's folder or in the root's): each run
 * starts that command, as Vitest starts a fork for the test file. Creating it adds a line `slot <BLAST_OUT>` to the file STUB_LOG names.
 */
export function stubVitestApi(installed_in: string): void {
    const folder = path.join(installed_in, 'node_modules/vitest');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'package.json'), '{"name":"vitest","type":"module","exports":{"./node":"./node.js"}}');
    fs.writeFileSync(path.join(folder, 'node.js'), `import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export async function createVitest() {
  appendFileSync(process.env.STUB_LOG, 'slot ' + process.env.BLAST_OUT + '\\n');
  return {
    vite: { config: { plugins: [{ name: 'engine-from-build', api: { assertFresh() {} } }] } },
    async init() {},
    getRootProject: () => ({ createSpecification: file => file }),
    async runTestSpecifications() {
      const { status } = spawnSync(fileURLToPath(new URL('../.bin/vitest', import.meta.url)), [], { stdio: 'inherit' });
      return { testModules: [{ ok: () => status === 0 }], unhandledErrors: [] };
    },
  };
}
`);
}
