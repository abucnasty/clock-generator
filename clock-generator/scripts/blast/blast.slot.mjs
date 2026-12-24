// One slot of a blast: a single Vitest that makes one build after another until none is left (<BLAST_OUT>/.drained), so that Vitest, its
// configuration and the transformed test files load once a slot. Each build still gets a fresh fork (Vitest's isolation, BLAST_ONE):
// the engine keeps memos, interned texts and counters in its modules, and no script can clear them. blast.sh installs it into
// tests/game/builds/.scratch/ (gitignored) and runs it there from clock-generator/; it is not run from scripts/.
// A build that fails ends the process with exit 1, and blast.sh starts the slot again: a pool that lost its fork is not used again.
// Env: that of blast.blastrun.ts, SCRATCH_INCLUDE and SCRATCH_SETUP (vitest.dist.config.ts), and BLAST_MADE (a file this
// leaves once a build succeeded, so that blast.sh counts only failures in a row).
import fs from 'node:fs';
import path from 'node:path';
import { createVitest } from 'vitest/node';

const { BLAST_OUT, BLAST_MADE, SCRATCH_INCLUDE } = process.env;
const vitest = await createVitest('test', { run: true, watch: false, config: path.join(path.dirname(SCRATCH_INCLUDE), 'vitest.scratch-dist.config.ts') });
await vitest.init();
const build = vitest.getRootProject().createSpecification(path.resolve(SCRATCH_INCLUDE));
const engine = vitest.vite.config.plugins.find(plugin => plugin.name === 'engine-from-build');
let failed = false;
while (!failed && !fs.existsSync(path.join(BLAST_OUT, '.drained'))) {
    // the plugin checks where it resolves an import, which a Vitest that runs again does not repeat
    engine.api.assertFresh();
    const { testModules, unhandledErrors } = await vitest.runTestSpecifications([build]);
    failed = unhandledErrors.length > 0 || testModules.length === 0 || testModules.some(module => !module.ok());
    if (!failed) fs.writeFileSync(BLAST_MADE, '');
}
// not vitest.close(): it waits for a fork that was killed
process.exit(failed ? 1 : 0);
