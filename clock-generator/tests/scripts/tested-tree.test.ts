// .github/scripts/tested-tree.sh: a release skips its tests only when the run of a push to master passed on the same tree. A
// wrong `true` would deploy a build that nothing tested, such as after a pull request that tested a quick build of the Rust core.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../../.github/scripts/tested-tree.sh');
const passed = {
    html_url: 'https://example.test/runs/1', event: 'push', head_branch: 'master', status: 'completed', conclusion: 'success',
    head_commit: { tree_id: 'tree-1' }, head_repository: { full_name: 'me/repo' },
};
const queued = { ...passed, status: 'queued', conclusion: null };
type Run = Omit<typeof passed, 'conclusion'> & { conclusion: string | null };

describe('tested-tree.sh', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tested-tree-')));
        fs.mkdirSync(path.join(dir, 'bin'));
        // answers each look at the runs with the next of `looks`, the last one again and again; `fail` is a failed call
        fs.writeFileSync(path.join(dir, 'bin/gh'), `#!/bin/sh
case $2 in
  repos/me/repo/commits/abc) printf 'abcdef123456\\ttree-1\\n' ;;
  'repos/me/repo/actions/workflows/test.yml/runs?branch=master&event=push&per_page=100')
    echo look >> "$STUB/looked"
    n=$(wc -l < "$STUB/looked")
    [ -e "$STUB/look-$n" ] || n=$(ls "$STUB" | grep -c '^look-')
    [ "$(cat "$STUB/look-$n")" != fail ] || exit 1
    cat "$STUB/look-$n" ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`, { mode: 0o755 });
        fs.writeFileSync(path.join(dir, 'bin/sleep'), '#!/bin/sh\necho "$1" >> "$STUB/slept"\n', { mode: 0o755 });
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const run = (looks: (Run[] | 'fail')[], ...minutes: string[]) => {
        looks.forEach((look, index) => fs.writeFileSync(path.join(dir, `look-${index + 1}`), look === 'fail' ? look : JSON.stringify({ workflow_runs: look })));
        const output = path.join(dir, 'output');
        fs.writeFileSync(output, '');
        const done = spawnSync('bash', [script, 'me/repo', 'abc', ...minutes], {
            encoding: 'utf8', timeout: 20_000, env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, STUB: dir, GITHUB_OUTPUT: output },
        });
        const slept = fs.existsSync(path.join(dir, 'slept')) ? fs.readFileSync(path.join(dir, 'slept'), 'utf8').trim().split('\n').length : 0;
        return { status: done.status, line: done.stdout.trim(), output: fs.readFileSync(output, 'utf8'), slept };
    };

    it('accepts a passed run of a push to master on the same tree', () => {
        const done = run([[{ ...passed, conclusion: 'failure' }, passed]]);
        expect(done).toEqual({ status: 0, line: 'tested: the tree tree-1 of abcdef1 passed test.yml on master, https://example.test/runs/1', output: 'tested=true\n', slept: 0 });
    });

    it.each<[string, Partial<Run>]>([
        ['of a pull request', { event: 'pull_request' }],
        ['by hand', { event: 'workflow_dispatch' }],
        ['of another branch', { head_branch: 'prod' }],
        ['on another tree', { head_commit: { tree_id: 'tree-2' } }],
        ['of a fork', { head_repository: { full_name: 'other/repo' } }],
    ])('does not accept a passed run %s', (_, change) => {
        const done = run([[{ ...passed, ...change }]]);
        expect(done).toMatchObject({ status: 0, output: 'tested=false\n', slept: 0 });
        expect(done.line).toMatch(/^not tested: no run of test\.yml for a push to master/);
    });

    it.each(['failure', 'cancelled', 'skipped', 'timed_out'])('does not accept a run that ended %s, and does not wait for it', conclusion => {
        const done = run([[{ ...passed, conclusion }]], '40');
        expect(done).toMatchObject({ status: 0, output: 'tested=false\n', slept: 0 });
        expect(done.line).toContain(`ended ${conclusion}`);
    });

    it('does not wait unless it is asked to', () => {
        expect(run([[queued]])).toMatchObject({ status: 0, output: 'tested=false\n', slept: 0 });
        expect(run([[queued]], '0')).toMatchObject({ status: 0, output: 'tested=false\n', slept: 0 });
    });

    it('waits for a run that is not listed yet, then for its end', () => {
        expect(run([[], [queued], [{ ...queued, status: 'in_progress' }], [queued], [passed]], '40')).toMatchObject({ output: 'tested=true\n', slept: 4 });
    });

    it('takes the end of the run it waited for, whatever it is', () => {
        expect(run([[queued], [{ ...passed, conclusion: 'failure' }]], '40')).toMatchObject({ output: 'tested=false\n', slept: 1 });
    });

    it('gives up at the end of its time', () => {
        const late = run([[queued]], '5');
        expect(late).toMatchObject({ status: 0, output: 'tested=false\n', slept: 10 });
        expect(late.line).toContain('has not ended');
    });

    it('gives up after a minute when no run comes', () => {
        expect(run([[]], '40')).toMatchObject({ status: 0, output: 'tested=false\n', slept: 2 });
    });

    it('goes on waiting when GitHub does not answer once', () => {
        expect(run([[queued], 'fail', [passed]], '40')).toMatchObject({ status: 0, output: 'tested=true\n', slept: 2 });
    });

    it('fails without an answer when GitHub cannot be read', () => {
        expect(run(['fail'])).toMatchObject({ status: 1, output: '', slept: 0 });
        expect(run(['fail'], '2')).toMatchObject({ status: 1, output: '' });
    });
});
