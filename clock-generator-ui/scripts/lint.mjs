// `npm run lint`: ESLint, the item-ref guard and the package guard, side by side. Prints the output of each when it ends, and
// fails when one of them does.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
// wherever npm put the package: in the root's node_modules or in this folder's
const eslint = path.join(path.dirname(createRequire(import.meta.url).resolve('eslint/package.json')), 'bin/eslint.js');
const checks = {
    'ESLint': [eslint, '.'],
    'item-ref guard': ['../clock-generator/scripts/item-ref-guard.js', 'tsconfig.app.json'],
    'package guard': ['../clock-generator/scripts/engine-boundaries.js', 'tsconfig.app.json'],
};

// The types run (LINT_TYPES=1, GitHub's check) runs the three side by side, as it always did. The run without types runs them one
// after another: the item-ref guard alone peaks at about 1.6 GiB, and side by side the three would add up to about 2.6 GiB on a machine.
const parallel = process.env.LINT_TYPES === '1';
const run = ([name, args]) => new Promise(resolve => {
    const start = Date.now();
    const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const output = [];
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => output.push(data));
    child.on('error', error => output.push(Buffer.from(`${error.message}\n`)));
    child.on('close', (code, signal) => {
        process.stdout.write(Buffer.concat(output));
        console.log(`${name}: ${code === 0 ? 'passed' : `failed (${signal ?? `exit ${code}`})`} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
        resolve(code === 0);
    });
});
// every check runs to its end, also after one failed
const entries = Object.entries(checks);
const passed = [];
if (parallel) passed.push(...await Promise.all(entries.map(run)));
else for (const entry of entries) passed.push(await run(entry));
process.exitCode = passed.every(Boolean) ? 0 : 1;
