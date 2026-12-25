// .github/scripts/record-builds.sh: only a pull request into master that does not change the record of a build that is checked after the
// merge leaves that build out. A wrong `pull-request` would let a new record in unchecked, or a release out.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../../.github/scripts/record-builds.sh');
const pull_request = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_WORKFLOW: 'Test', GITHUB_BASE_REF: 'master' };

describe('record-builds.sh', () => {
    let dir: string, repo: string;

    const git = (...args: string[]) => {
        const done = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } });
        if (done.status !== 0) throw new Error(done.stderr);
    };
    const write = (name: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
        fs.writeFileSync(path.join(repo, name), text);
    };
    const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'change'); };
    /** Commits the change on a branch and merges it, as GitHub does for a pull request */
    const merge = (change: () => void) => {
        git('checkout', '-q', '-b', 'topic');
        change();
        commit();
        git('checkout', '-q', 'main');
        write('clock-generator/record/base.json', 'a commit of the base only');
        commit();
        git('merge', '-q', '--no-ff', '-m', 'merge', 'topic');
    };
    const run = (env: Record<string, string> = {}, cwd = repo) => {
        const output = path.join(dir, 'output');
        fs.writeFileSync(output, '');
        const done = spawnSync('bash', [script], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...pull_request, ...env, GITHUB_OUTPUT: output } });
        return { status: done.status, output: fs.readFileSync(output, 'utf8') };
    };
    const all = { status: 0, output: 'builds=all\n' };
    const without = { status: 0, output: 'builds=pull-request\n' };
    const list = 'clock-generator/ci/after-merge-builds.json';
    const record = 'clock-generator/record/variants-SLOW.json';

    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'record-builds-')));
        repo = path.join(dir, 'repo');
        fs.mkdirSync(repo);
        git('init', '-q', '-b', 'main');
        write('clock-generator/src/index.ts', 'const code = 1;');
        write(list, '["variants-SLOW"]');
        write(record, '{"job": "variants-SLOW", "long": "enough to be found as a rename"}');
        commit();
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('leaves the build out of a pull request into master that does not change its record', () => {
        merge(() => { write('clock-generator/src/index.ts', 'changed'); write('clock-generator/record/variants-SLOW_2.json', '{}'); write('clock-generator/record/MOVES.md', 'variants-SLOW'); });
        expect(run()).toEqual(without);
        // the jobs run their steps in a folder of the repository
        expect(run({}, path.join(repo, 'clock-generator'))).toEqual(without);
    });

    it('does not count a record that only the base changed', () => {
        git('checkout', '-q', '-b', 'topic');
        write('clock-generator/src/index.ts', 'changed');
        commit();
        git('checkout', '-q', 'main');
        write(record, 'moved in the base');
        commit();
        git('merge', '-q', '--no-ff', '-m', 'merge', 'topic');
        expect(run()).toEqual(without);
    });

    it.each<[string, () => void]>([
        ['changes', () => write(record, 'changed')],
        ['deletes', () => git('rm', '-q', record)],
        ['renames', () => git('mv', record, 'clock-generator/record/variants-OTHER.json')],
    ])('generates every build when a pull request into master %s the record of the build', (_, change) => {
        merge(change);
        expect(run()).toEqual(all);
        expect(run({}, path.join(repo, 'clock-generator'))).toEqual(all);
    });

    it('generates every build for a pull request into prod or another branch, and in any other run', () => {
        merge(() => write('clock-generator/src/index.ts', 'changed'));
        const others: Record<string, string>[] = [{ GITHUB_BASE_REF: 'prod' }, { GITHUB_BASE_REF: 'feature/x' }, { GITHUB_BASE_REF: '' }, { GITHUB_EVENT_NAME: 'push' }, { GITHUB_WORKFLOW: 'Release' }];
        for (const env of others) {
            expect(run(env), JSON.stringify(env)).toEqual(all);
        }
    });

    it('generates every build when the checkout is not a merge commit', () => {
        write('README.md', '1');
        commit();
        expect(run()).toEqual(all);
    });

    it('fails without an answer when the list or the commit cannot be read', () => {
        merge(() => write(list, 'not a list'));
        expect(run().status).not.toBe(0);
        expect(run().output).toBe('');
        expect(run({ GIT_OBJECT_DIRECTORY: path.join(dir, 'gone') }).output).not.toContain('pull-request');
    });
});
