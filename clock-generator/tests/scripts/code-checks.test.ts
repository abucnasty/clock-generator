// scripts/ci/code-checks.js, run on small made-up checks in place of its own, and on its own ones with a stub of npm.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../scripts/ci/code-checks.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'code-checks-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface Check { command: string[]; cwd?: string; after?: string }
/** A check that runs this JavaScript */
const node = (code: string, after?: string): Check => ({ command: [process.execPath, '-e', code], after });

/** The exit code of the script, its lines, and those from the line of the result on. Without checks it runs its own */
function run(checks?: Record<string, Check>, env = process.env) {
    const file = path.join(tmp, 'checks.json');
    if (checks) fs.writeFileSync(file, JSON.stringify(checks));
    const { status, stdout, stderr } = spawnSync(process.execPath, checks ? [script, file] : [script], { encoding: 'utf8', cwd: tmp, timeout: 20_000, env });
    expect(stderr).toBe('');
    const lines = stdout.trimEnd().replace(/\d+\.\d s/g, '<seconds>').split('\n');
    return { status, lines, result: lines.slice(lines.findIndex(line => /^(All|Failed)/.test(line))) };
}

describe('code-checks.js', () => {
    it('passes when every check passes, and prints the output of each in one piece under its name', () => {
        // the two write in turns: each waits for the file of the other
        const wait = (name: string) => `while (!fs.existsSync('${name}'));`;
        const { status, lines } = run({
            one: node(`console.log('one, first'); fs.writeFileSync('a', ''); ${wait('b')} console.error('one, last'); fs.writeFileSync('c', '')`),
            two: node(`${wait('a')} console.log('two, first'); fs.writeFileSync('b', ''); ${wait('c')} console.log('two, last')`),
        });
        const text = lines.join('\n');
        expect(text).toContain('one: passed (<seconds>)\none, first\none, last\n');
        expect(text).toContain('two: passed (<seconds>)\ntwo, first\ntwo, last\n');
        expect(lines.at(-1)).toBe('All 2 checks passed (<seconds>)');
        expect(status).toBe(0);
    });

    it('fails when one check fails, after the others have ended', () => {
        const { status, lines, result } = run({
            bad: node(`console.log('the reason'); process.exitCode = 3`),
            slow: node(`setTimeout(() => console.log('slow has ended'), 300)`),
        });
        expect(lines.join('\n')).toContain('bad: failed, exit 3 (<seconds>)\nthe reason\n');
        expect(lines).toContain('slow has ended');
        expect(result).toEqual(['Failed: 1 of 2 checks (<seconds>)', '- bad: exit 3']);
        expect(status).toBe(1);
    });

    it('names every check that failed: by its exit, by a signal, and one that cannot start', () => {
        const { status, result } = run({
            exits: node('process.exitCode = 1'),
            killed: node(`process.kill(process.pid, 'SIGKILL')`),
            missing: { command: [path.join(tmp, 'no-such-program')] },
            good: node(''),
        });
        expect(result).toEqual([
            'Failed: 3 of 4 checks (<seconds>)',
            '- exits: exit 1',
            '- killed: SIGKILL',
            `- missing: spawn ${path.join(tmp, 'no-such-program')} ENOENT`,
        ]);
        expect(status).toBe(1);
    });

    it('starts a check when the one it waits for has ended, also when that one failed', () => {
        const { status, lines, result } = run({
            build: node(`setTimeout(() => { fs.writeFileSync('built', ''); process.exitCode = 2 }, 300)`),
            reader: node(`console.log('built: ' + fs.existsSync('built'))`, 'build'),
        });
        expect(lines).toContain('built: true');
        expect(result).toEqual(['Failed: 1 of 2 checks (<seconds>)', '- build: exit 2']);
        expect(status).toBe(1);
    });

    describe('with its own checks', () => {
        const repository = path.resolve(__dirname, '../../..');
        /** Runs them with a stub of npm that notes each start, with the folder and the arguments, and the end of the build */
        const runOwn = (build_exit: number) => {
            const bin = fs.mkdtempSync(path.join(tmp, 'bin-'));
            const log = path.join(bin, 'log');
            // the build ends once the other three that do not wait for it have started (it gives up after 5 s), and a moment later: a
            // check that no longer waits would show before its end
            fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh
echo "$(pwd -P): $*" >> '${log}'
[ "$*" = 'run build' ] || exit 0
i=0; while [ "$(wc -l < '${log}')" -lt 4 ] && [ "$i" -lt 100 ]; do sleep 0.05; i=$((i + 1)); done
sleep 0.3
echo 'build ended' >> '${log}'
exit ${build_exit}
`, { mode: 0o755 });
            const done = run(undefined, { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` });
            const calls = fs.readFileSync(log, 'utf8').trimEnd().split('\n').map(line => line.replace(`${fs.realpathSync(repository)}/`, ''));
            const end = calls.indexOf('build ended');
            return { ...done, before: calls.slice(0, end).sort(), after: calls.slice(end + 1).sort() };
        };
        // the lint is the run with types: the one that finds the faults that need them. The page's knip is not here (test.yml)
        const before = ['clock-generator-ui: run check:icons', 'clock-generator: run build', 'clock-generator: run lint:types', 'clock-generator: run test:typecheck'];
        const after = ['clock-generator-ui: run lint:types', 'clock-generator-ui: run typecheck', 'clock-generator: run knip', 'clock-generator: run knip:prod'];

        it('checks the engine and the page, and starts what reads the build after it', () => {
            expect(runOwn(0)).toMatchObject({ status: 0, before, after, result: ['All 8 checks passed (<seconds>)'] });
        });

        it('fails when the build fails, and still runs the rest', () => {
            expect(runOwn(1)).toMatchObject({ status: 1, before, after, result: ['Failed: 1 of 8 checks (<seconds>)', '- build: exit 1'] });
        });
    });
});
