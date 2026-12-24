// .github/scripts/job-due.sh: only a pull request that changes documentation and nothing else leaves a job of test.yml without
// tests. A wrong `false` would let a change of code pass every check.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../../.github/scripts/job-due.sh');
const pull_request = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_WORKFLOW: 'Test', GITHUB_BASE_REF: 'master' };

describe('job-due.sh', () => {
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
    const due = { status: 0, output: 'due=true\n' };
    const not_due = { status: 0, output: 'due=false\n' };

    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'job-due-')));
        repo = path.join(dir, 'repo');
        fs.mkdirSync(repo);
        git('init', '-q', '-b', 'main');
        write('clock-generator/src/index.ts', 'const code = 1; // long enough to be found as a rename');
        commit();
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('has nothing to test when a pull request to master or prod changes documentation only', () => {
        merge(() => { write('README.md', '1'); write('docs/a.tsv', '1'); write('clock-generator/docs/b.txt', '1'); write('clock-generator/src/notes.md', '1'); });
        expect(run()).toEqual(not_due);
        expect(run({ GITHUB_BASE_REF: 'prod' })).toEqual(not_due);
        // most jobs run their steps in a folder of the repository
        expect(run({}, path.join(repo, 'clock-generator'))).toEqual(not_due);
    });

    it('tests a push, a run by hand, a release and a pull request to another branch, whatever they change', () => {
        merge(() => write('README.md', '1'));
        expect(run({ GITHUB_EVENT_NAME: 'push', GITHUB_BASE_REF: '' })).toEqual(due);
        expect(run({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_BASE_REF: '' })).toEqual(due);
        expect(run({ GITHUB_WORKFLOW: 'Release' })).toEqual(due);
        expect(run({ GITHUB_BASE_REF: 'feature/x' })).toEqual(due);
    });

    it.each(['clock-generator/src/index.ts', '.github/workflows/test.yml', 'clock-generator-ui/docs/a.txt', 'clock-generator/docs.ts', 'dócs/ä.ts'])('tests a change of %s beside documentation', name => {
        merge(() => { write('README.md', '1'); write(name, 'changed'); });
        expect(run()).toEqual(due);
    });

    it('tests code that is moved to a Markdown file', () => {
        merge(() => git('mv', 'clock-generator/src/index.ts', 'moved.md'));
        expect(run()).toEqual(due);
    });

    it('tests a checkout that is not a merge commit', () => {
        write('README.md', '1');
        commit();
        expect(run()).toEqual(due);
    });

    it('never says documentation only when the commit cannot be read', () => {
        merge(() => write('README.md', '1'));
        expect(run()).toEqual(not_due);
        expect(run({ GIT_OBJECT_DIRECTORY: path.join(dir, 'gone') }).output).not.toContain('false');
    });
});
