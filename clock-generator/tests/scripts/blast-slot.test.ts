// scripts/blast/blast.slot.mjs on the real Vitest, in a small package whose test file claims builds as blast.blastrun.ts does with
// BLAST_ONE: every build of a slot runs in a process of its own and sees nothing of the one before it, a fork that is killed ends the
// slot's process, and dist/ is checked against src/ before every build.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const scripts_dir = path.resolve(__dirname, '../../scripts/blast');
const SCRATCH = 'tests/game/builds/.scratch';
let dir: string;

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-slot-'));
    const files: Record<string, string> = {
        'package.json': '{"type":"commonjs"}',
        'src/data/factorio-data-file.ts': 'export {};', 'dist/data/factorio-data-file.js': '',
        // an engine that keeps a count from one build to the next
        'src/engine.ts': 'let made = 0; export const next = () => ++made;', 'dist/engine.js': 'let made = 0; exports.next = () => ++made;',
        [`${SCRATCH}/slot.blastrun.ts`]: `import fs from 'fs';
import { test } from 'vitest';
import { next } from '../../../../src/engine';
test('build', () => {
    const { BLAST_OUT, STUB_KILL, STUB_TOUCH } = process.env;
    const build = ['A', 'B', 'C'].find(name => !fs.existsSync(BLAST_OUT + '/' + name));
    if (build === undefined) { fs.writeFileSync(BLAST_OUT + '/.drained', ''); return; }
    fs.writeFileSync(BLAST_OUT + '/' + build, JSON.stringify({ pid: process.pid, made: next(), left: process.env.LEFT ?? null }));
    process.env.LEFT = build;
    if (build === STUB_KILL) process.kill(process.pid, 'SIGKILL');
    if (build === STUB_TOUCH) fs.utimesSync('src/engine.ts', new Date(), new Date(Date.now() + 60_000));
});
`,
    };
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    }
    fs.copyFileSync(path.join(scripts_dir, 'blast.slot.mjs'), path.join(dir, SCRATCH, 'blast.slot.mjs'));
    fs.copyFileSync(path.join(scripts_dir, 'vitest.dist.config.ts'), path.join(dir, SCRATCH, 'vitest.scratch-dist.config.ts'));
    // the node_modules that holds Vitest: the engine's or, when the page has the same version, the root's
    fs.symlinkSync(path.resolve(require.resolve('vitest/package.json'), '../..'), path.join(dir, 'node_modules'));
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** One start of the slot's process on a new folder; `builds` are those that were claimed */
function slot(extra: Record<string, string> = {}) {
    const out = fs.mkdtempSync(path.join(dir, 'out-'));
    // the variables of the Vitest that runs this test would reach the one it starts
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VITEST|VITE_|TEST$|NODE_ENV$|BLAST_|SCRATCH_)/.test(name)));
    const done = spawnSync(process.execPath, [`${SCRATCH}/blast.slot.mjs`], { cwd: dir, encoding: 'utf8', timeout: 50_000,
        env: { ...env, NO_COLOR: '1', SCRATCH_INCLUDE: `${SCRATCH}/slot.blastrun.ts`, BLAST_OUT: out, BLAST_MADE: path.join(out, '.made'), ...extra } });
    const builds = ['A', 'B', 'C'].filter(name => fs.existsSync(path.join(out, name)));
    return { status: done.status, said: done.stdout + done.stderr, builds, made: fs.existsSync(path.join(out, '.made')),
        left: () => builds.map(name => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8')) as { pid: number; made: number; left: string | null }) };
}

describe('blast.slot.mjs', () => {
    it('makes every build in a new process, with nothing left from the one before', () => {
        const done = slot();
        expect(done.status, done.said).toBe(0);
        expect(done.builds).toEqual(['A', 'B', 'C']);
        const left = done.left();
        expect(new Set(left.map(build => build.pid)).size).toBe(3);
        expect(left.map(build => [build.made, build.left])).toEqual([[1, null], [1, null], [1, null]]);
    });

    it.each([['A', false], ['B', true]])('ends with a failure when the process of build %s is killed (one made before it: %s)', (killed, made) => {
        const done = slot({ STUB_KILL: killed });
        expect(done.status, done.said).toBe(1);
        expect([done.builds.at(-1), done.made]).toEqual([killed, made]);
    });

    it('stops before the next build when a source file is newer than dist/', () => {
        const done = slot({ STUB_TOUCH: 'A' });
        expect(done.status, done.said).toBe(1);
        expect(done.builds).toEqual(['A']);
        expect(done.said).toContain('dist/ is missing or older than 1 source files (src/engine.ts)');
    });
});
