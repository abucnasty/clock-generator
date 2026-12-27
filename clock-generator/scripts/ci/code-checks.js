#!/usr/bin/env node
// The code checks of the engine and of the page, side by side (`npm run checks`; CI runs them on 4 processors). The output of each
// is printed when it ends. All run to their end, and the last lines name those that failed. Usage:
//   node scripts/ci/code-checks.js [checks.json]     other checks than the ones below (the tests of this script)
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const engine = path.resolve(__dirname, '..', '..');
const page = path.resolve(engine, '..', 'clock-generator-ui');

// `after` names a check further up that has to end first, whatever its result. The build writes dist/, so whatever looks there
// waits for it: the page's lint and type check read the declarations, and Knip resolves the package's exports to its files.
// tsconfig.json leaves out `dist/**`: with `dist`, ESLint would list that folder. The same goes for `dist-page/**`.
const checks = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : {
    'lint': { command: ['npm', 'run', 'lint:types'], cwd: engine },
    'build': { command: ['npm', 'run', 'build'], cwd: engine },
    'test:typecheck': { command: ['npm', 'run', 'test:typecheck'], cwd: engine },
    'page check:icons': { command: ['npm', 'run', 'check:icons'], cwd: page },
    'page lint': { command: ['npm', 'run', 'lint:types'], cwd: page, after: 'build' },
    'page type check': { command: ['npm', 'run', 'typecheck'], cwd: page, after: 'build' },
    'knip': { command: ['npm', 'run', 'knip'], cwd: engine, after: 'build' },
    'knip:prod': { command: ['npm', 'run', 'knip:prod'], cwd: engine, after: 'build' },
};

const secondsSince = start => `${((Date.now() - start) / 1000).toFixed(1)} s`;

/** Runs a check, prints its output, and gives why it failed, or null */
const run = (name, { command: [program, ...args], cwd }) => new Promise(resolve => {
    const start = Date.now();
    // npm is a .cmd file on Windows, which only a shell starts
    const child = spawn(program, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    const output = [];
    let error;
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => output.push(data));
    child.on('error', ({ message }) => { error = message; });
    // follows an `error` as well
    child.on('close', (code, signal) => {
        const failure = error ?? signal ?? (code === 0 ? null : `exit ${code}`);
        const text = Buffer.concat(output).toString().trimEnd();
        console.log(`== ${name}: ${failure ? `failed, ${failure}` : 'passed'} (${secondsSince(start)})\n${text}${text && '\n'}`);
        resolve(failure);
    });
});

async function main() {
    const start = Date.now();
    const ended = {};
    for (const [name, check] of Object.entries(checks)) {
        if (check.after && !ended[check.after]) throw Error(`${name} waits for ${check.after}, which is not further up`);
        ended[name] = Promise.resolve(ended[check.after]).then(() => run(name, check));
    }
    const names = Object.keys(ended);
    const failures = (await Promise.all(Object.values(ended))).flatMap((failure, i) => failure ? [`- ${names[i]}: ${failure}`] : []);
    if (failures.length === 0) return console.log(`All ${names.length} checks passed (${secondsSince(start)})`);
    console.log([`Failed: ${failures.length} of ${names.length} checks (${secondsSince(start)})`, ...failures].join('\n'));
    process.exitCode = 1;
}

main();
