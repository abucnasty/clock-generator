#!/usr/bin/env node
// Rewrites clock-generator-ui/scripts/test-durations.json, which deals the page's test files out to the CI shards by duration
// (ci/shards.cjs), from the logs of the jobs `UI unit <n>/2` and `UI samples <n>/2` of the Test workflow. Usage:
//   gh api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/<job id>/logs > <file>.log    (for each job)
//   node scripts/ci/update-page-durations.js <file>.log [more logs, of other runs]
// A file counts the seconds of its tests and an equal share of what its job took to load all of its files. A file in several logs
// gets the median. A file in no log keeps its old figure if it still exists.
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const median = require('./median');

const packageDir = path.resolve(__dirname, '../../../clock-generator-ui');
const target = path.join(packageDir, 'scripts/test-durations.json');
const logs = process.argv.slice(2);
if (logs.length === 0) {
    console.error('Usage: node scripts/ci/update-page-durations.js <log of a job> [...]');
    process.exit(2);
}

/** The seconds of a figure of Vitest, such as `83ms`, `2.41s` or `1.2m` */
const secondsOf = (value, unit) => Number(value) * { ms: 0.001, s: 1, m: 60 }[unit];

const measured = {};
for (const log of logs) {
    const text = stripVTControlCharacters(fs.readFileSync(log, 'utf8'));
    const files = [...text.matchAll(/ [✓❯] (\S+\.test\.tsx?) \(\d+ tests?[^)]*\) ([\d.]+)(ms|s|m)\b/g)];
    const summary = /Duration .*\((.*)\)/.exec(text);
    if (files.length === 0 || !summary) {
        console.error(`${log} holds no test run`);
        process.exit(1);
    }
    const loading = [...summary[1].matchAll(/(?:setup|import|environment) ([\d.]+)(ms|s|m)\b/g)]
        .reduce((sum, [, value, unit]) => sum + secondsOf(value, unit), 0) / files.length;
    for (const [, name, value, unit] of files) (measured[name] ??= []).push(secondsOf(value, unit) + loading);
}
const durations = fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : {};
for (const [name, times] of Object.entries(measured)) durations[name] = Math.round(median(times) * 10) / 10;
const kept = Object.fromEntries(Object.entries(durations).filter(([key]) => fs.existsSync(path.join(packageDir, key))).sort(([a], [b]) => (a < b ? -1 : 1)));
fs.writeFileSync(target, JSON.stringify(kept, null, 1) + '\n');
console.log(`${Object.keys(kept).length} files from ${logs.length} logs, written to ${target}`);
