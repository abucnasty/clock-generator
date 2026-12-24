// .github/workflows/changelog.yml: it always reports, holds no rights, and gives the texts of a pull request to the script as data.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readWorkflow } from '../ci/workflow';

const root = path.resolve(__dirname, '../../..');
const { on, jobs, steps, step, source } = readWorkflow(fs.readFileSync(path.join(root, '.github/workflows/changelog.yml'), 'utf8'));

describe('changelog.yml', () => {
    let folder: string;
    const git = (...args: string[]) => {
        const { status, stderr } = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8' });
        if (status !== 0) throw new Error(stderr);
    };
    beforeAll(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-workflow-'));
        git('init', '-q');
        fs.symlinkSync(path.join(root, 'clock-generator'), path.join(folder, 'clock-generator'));
        fs.writeFileSync(path.join(folder, 'CHANGELOG.md'), 'old\n');
        git('add', 'CHANGELOG.md');
        git('commit', '-q', '-m', 'base');
    });
    afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

    it('runs on every pull request and again when its description is edited, and always reports', () => {
        expect(on).toEqual({ pull_request: { types: ['opened', 'synchronize', 'reopened', 'edited'] } });
        expect(Object.keys(jobs)).toEqual(['changelog']);
        expect(jobs.changelog.if).toBeUndefined();
    });

    it('uses no secrets and puts no text of the pull request into a script', () => {
        expect(source('changelog').body).not.toMatch(/secrets\./);
        for (const { run } of steps('changelog')) expect(run ?? '').not.toContain('${{');
    });

    it('sees whether the pull request changes CHANGELOG.md', () => {
        const check = () => spawnSync('bash', ['-ec', step('changelog', 'Check the entries').run!], {
            cwd: folder, encoding: 'utf8',
            env: { PATH: process.env.PATH, BASE_BRANCH: 'master', HEAD_BRANCH: 'fix/a', DESCRIPTION: '**Changelog:** none: no user impact' },
        });
        git('commit', '-q', '--allow-empty', '-m', 'without');
        expect(check().status).toBe(0);
        fs.writeFileSync(path.join(folder, 'CHANGELOG.md'), 'new\n');
        git('commit', '-q', '-am', 'with');
        const { status, stdout } = check();
        expect(status).toBe(1);
        expect(stdout).toContain('Take the change of CHANGELOG.md out');
    });
});
