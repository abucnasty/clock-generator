// .github/workflows/preview-release.yml: the job that builds the branch has no secrets, and the job that has them runs
// nothing of the branch.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWorkflow } from '../ci/workflow';

const workflows = path.resolve(__dirname, '../../../.github/workflows');
const read = (name: string) => readWorkflow(fs.readFileSync(path.join(workflows, name), 'utf8'));
const { on, env, jobs, steps, step, source } = read('preview-release.yml');
const uses = (job: string) => steps(job).flatMap(item => item.uses ?? []);

describe('preview-release.yml', () => {
    it('is started by hand only, and works on master only', () => {
        expect(Object.keys(on)).toEqual(['workflow_dispatch']);
        expect(Object.keys(jobs)).toEqual(['build', 'upload']);
        for (const id of ['build', 'upload']) expect(jobs[id].if, id).toContain("github.ref == 'refs/heads/master'");
    });

    it('builds the branch without environment, secrets or cache saves, staging master helpers to restore exact master keys', () => {
        const expected_modules_restore = read('test.yml').steps('ui-shards').find(item => item.id === 'modules')!.with;
        expect(jobs.build.environment).toBeUndefined();
        expect(source('build').body).not.toMatch(/secrets\./);
        expect(uses('build')).toEqual([
            'actions/checkout@v7',
            'actions/checkout@v7',
            'actions/setup-node@v7',
            'actions/cache/restore@v6',
            'actions/cache/restore@v6',
            'actions/upload-artifact@v7',
        ]);
        expect(JSON.stringify(env)).not.toContain('secrets');
        const [helper_checkout, branch_checkout] = steps('build').filter(item => item.uses === 'actions/checkout@v7');
        expect(helper_checkout.with).toEqual({
            path: '.preview-helpers',
            'sparse-checkout': '.github/scripts',
            'sparse-checkout-cone-mode': false,
            'persist-credentials': false,
        });
        expect(branch_checkout.with).toEqual({
            ref: 'refs/heads/${{ inputs.branch }}',
            'persist-credentials': false,
        });
        expect(step('build', 'Stage preview build helpers').run).toContain('$RUNNER_TEMP/preview-scripts');
        expect(step('build', 'Shipping WASM cache key').run).toBe('"$RUNNER_TEMP/preview-scripts/preview-build.sh" key');
        const wasm_restore = step('build', 'Restore shipping WASM');
        expect(wasm_restore.with).toEqual({
            path: 'clock-generator-ui/src/worker/core/engine_wasm_session.wasm',
            key: '${{ steps.wasm-key.outputs.key }}',
        });
        expect(wasm_restore.with).not.toHaveProperty('restore-keys');
        const modules_restore = step('build', 'Restore node_modules');
        expect(modules_restore.with).toEqual(expected_modules_restore);
        expect(modules_restore.with).not.toHaveProperty('restore-keys');
        expect(source('build').body).not.toContain('SIMULATOR_BUILD');
        expect(step('build', 'Build').run).toBe('PREVIEW_COMMIT="${COMMIT::7}" "$RUNNER_TEMP/preview-scripts/preview-build.sh" build');
    });

    it('uploads from master, with the files of the branch outside the checkout', () => {
        expect(jobs.upload.environment).toBe('cloudflare');
        expect(uses('upload')).toEqual(['actions/checkout@v7', 'actions/setup-node@v7', 'actions/download-artifact@v8']);
        const [checkout, , download] = steps('upload');
        expect(checkout.with).not.toHaveProperty('ref');
        expect(download.with!.path).toBe('${{ runner.temp }}/site');
        const runs = steps('upload').map(item => item.run ?? '').join('\n');
        expect(runs).not.toMatch(/npm (ci|run)|npx|node /);
        expect(runs).not.toMatch(/wrangler deploy/);
        expect(runs).toContain('wrangler versions upload --assets "$RUNNER_TEMP/site" --preview-alias "$ALIAS"');
    });

    it('puts no input into a script, only into its environment', () => {
        for (const id of ['build', 'upload']) {
            for (const { run } of steps(id)) expect(run ?? '').not.toContain('${{');
        }
    });

    it('uses the wrangler of release.yml', () => {
        expect(env.WRANGLER_VERSION).toBe(read('release.yml').env.WRANGLER_VERSION);
    });

    it('accepts release/<slug> and feature/<slug> only, and makes the alias', () => {
        const check = (branch: string) => {
            const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-release-'));
            try {
                const output = path.join(folder, 'output');
                fs.writeFileSync(output, '');
                const { status } = spawnSync('bash', ['-ec', step('build', 'Check the name of the branch').run!], {
                    env: { PATH: process.env.PATH, BRANCH: branch, GITHUB_OUTPUT: output },
                });
                return [status, fs.readFileSync(output, 'utf8').trim()];
            } finally {
                fs.rmSync(folder, { recursive: true });
            }
        };
        for (const type of ['release', 'feature']) {
            expect(check(`${type}/faster-generation`)).toEqual([0, `alias=${type}-faster-generation`]);
            const longest = `${type}/${'a'.repeat(39)}`;
            expect(check(longest)).toEqual([0, `alias=${type}-${'a'.repeat(39)}`]);
            for (const branch of [`${longest}a`, type, ...['', 'A', 'a/b', 'a-', '-a', 'a--b', 'a b', 'a\nb', 'a;id', '$(id)', '../a'].map(slug => `${type}/${slug}`)]) {
                expect(check(branch), branch).toEqual([1, '']);
            }
        }
        for (const branch of ['', 'master', 'prod', 'fix/a', 'features/a', 'xfeature/a', 'refs/heads/feature/a', 'feature/a\nrelease/a', '$(id)']) {
            expect(check(branch), branch).toEqual([1, '']);
        }
    });
});
