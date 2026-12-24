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

const passed = await Promise.all(Object.entries(checks).map(([name, args]) => new Promise(resolve => {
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
})));
process.exitCode = passed.every(Boolean) ? 0 : 1;
