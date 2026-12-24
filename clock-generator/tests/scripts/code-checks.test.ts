// scripts/ci/code-checks.js, run on small made-up checks in place of its own.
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

/** The exit code of the script, its lines, and those from the line of the result on */
function run(checks: Record<string, Check>) {
    const file = path.join(tmp, 'checks.json');
    fs.writeFileSync(file, JSON.stringify(checks));
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, file], { encoding: 'utf8', cwd: tmp, timeout: 20_000 });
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
});
