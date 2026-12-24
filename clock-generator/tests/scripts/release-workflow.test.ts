// .github/workflows/release.yml: a job that needs another job has a status function in its `if`. Without one GitHub adds
// `success()`, which is false when a job further up the chain was skipped, and `tests` is skipped when the Test run of
// master passed on the same tree. Before this check, `production` was skipped on such a release.
// It also checks where the variable `PREVIEW_COMMIT` is set: on the build line of the `preview` job and nowhere else,
// so that the page of the preview has a banner with the commit and the page of production has none.
// And it checks that the Cloudflare secrets are read only by the two jobs of the environment that holds them.
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { readWorkflow } from '../ci/workflow';

const release_yml = path.resolve(__dirname, '../../../.github/workflows/release.yml');

function withoutStatusFunction(jobs: ReturnType<typeof readWorkflow>['jobs']) {
    return Object.keys(jobs).filter(id => jobs[id].needs?.length
        && !/\b(always|cancelled|failure|success)\(\)/.test(jobs[id].if ?? ''));
}

describe('release.yml', () => {
    const text = fs.readFileSync(release_yml, 'utf8');
    const { on, env, concurrency, jobs, steps, step, source } = readWorkflow(text);
    const scripts = (id: string) => steps(id).map(item => item.run).join('\n');
    const condition = (id: string) => jobs[id].if ?? '';

    it('reads the jobs it is meant to have', () => {
        expect(Object.keys(jobs)).toEqual(['lookup', 'tests', 'release', 'production', 'preview']);
        expect([jobs.production.needs].flat()).toEqual(['release']);
    });

    it('gives every job that needs another job a status function in its if', () => {
        expect(withoutStatusFunction(jobs)).toEqual([]);
    });

    it('runs production only when release succeeded', () => {
        expect(condition('production')).toContain("needs.release.result == 'success'");
    });

    it('finds a job that GitHub would skip after a skipped job further up', () => {
        const before = [
            '    needs: release',
            "    if: needs.release.outputs.released == 'true' # !cancelled()",
        ].join('\n');
        const parsed = readWorkflow(`jobs:\n  production:\n${before}\n`);
        expect(withoutStatusFunction(parsed.jobs)).toEqual(['production']);
    });

    it('runs for a push to master or prod or by hand, and releases and deploys only on prod', () => {
        expect(on).toEqual({ push: { branches: ['master', 'prod'] }, workflow_dispatch: null });
        for (const id of ['release', 'production']) {
            expect(condition(id), id).toMatch(/^\$\{\{ !cancelled\(\) && github\.ref == 'refs\/heads\/prod' && /);
            expect(condition(id), id).not.toContain('master');
        }
    });

    it('queues each branch by itself, so that a push to master cannot cancel a release that waits', () => {
        expect(concurrency).toEqual({ group: 'release-${{ github.ref }}', 'cancel-in-progress': false });
    });

    describe('a release of the generator alone', () => {
        const find_step = step('release', 'Find what is new').run!;

        it('reads no removed file, calls no mod workflow, queries no portal and uploads no mod', () => {
            expect(text).not.toMatch(/sidecar|portal|FACTORIO_MOD_API_KEY|publish-/i);
            expect(text).not.toMatch(/uses:\s*\.\/\.github\/workflows\/(?!test\.yml)/);
        });

        it('refuses a push whose generator version already has a release', () => {
            expect(find_step).toContain('gh release view "v$VERSION"');
            expect(find_step).toContain('Nothing to release');
            expect(find_step).toContain('exit 1');
        });

        it('makes the tag and the release only for a new generator version, and says so in its output', () => {
            expect(find_step).toContain('echo "generator=true" >> "$GITHUB_OUTPUT"');
            const create = step('release', 'Create GitHub Release');
            expect(create.if).toBe("steps.new.outputs.generator == 'true'");
            expect(create.run).toContain('.github/scripts/create-release.sh "$VERSION" "$GITHUB_SHA"');
            expect(jobs.release.outputs?.released).toBe('${{ steps.release.outputs.released }}');
        });

        it('checks that the engine and the UI have the same version', () => {
            expect(step('release', 'Check versions are in sync').run).toContain('versions differ: clock-generator $GENERATOR, clock-generator-ui $UI');
        });

        it('releases nothing on a run by hand, where the job succeeds with its steps skipped', () => {
            for (const name of ['Check versions are in sync', 'Find what is new']) {
                expect(step('release', name).if, name).toBe("github.event_name == 'push'");
            }
        });

        it('deploys production from the released tag, or from the latest tag on a run by hand', () => {
            expect(condition('production')).toContain("needs.release.outputs.released == 'true'");
            expect(condition('production')).toContain("github.event_name == 'workflow_dispatch'");
            expect(scripts('production')).toContain('releases/latest');
            expect(scripts('production')).toContain('wrangler deploy');
        });
    });

    describe('the tests and the tested tree', () => {
        it('skips the tests only for a tree that the script finds tested on master', () => {
            expect(condition('tests')).toBe("${{ !cancelled() && needs.lookup.outputs.tested != 'true' }}");
            expect(jobs.lookup.outputs).toEqual({ tested: '${{ steps.tested.outputs.tested }}' });
            const lookup = step('lookup', 'Was this tree tested on master?');
            expect(lookup).toMatchObject({ id: 'tested', if: "github.event_name == 'push'" });
            expect(lookup.run).toBe('.github/scripts/tested-tree.sh "$REPO" "$GITHUB_SHA" "$MINUTES"');
            // a push to master starts the run it waits for; a release does not wait and runs the tests itself
            expect(lookup.env!.MINUTES).toBe("${{ github.ref == 'refs/heads/master' && '40' || '0' }}");
            // longer than the wait, so that the tests run when it gives up
            expect((jobs.lookup as Record<string, unknown>)['timeout-minutes']).toBeGreaterThan(40);
        });

        it('compiles what it deploys itself, from the commit, with the whole build script', () => {
            const preview_release = readWorkflow(fs.readFileSync(path.resolve(path.dirname(release_yml), 'preview-release.yml'), 'utf8'));
            for (const [id, items] of [['production', steps('production')], ['preview', steps('preview')], ['build', preview_release.steps('build')]] as const) {
                const run = items.map(item => item.run ?? '').join('\n');
                expect.soft(run.match(/npm run build$/gm), id).toHaveLength(1);
                expect.soft(items.filter(({ uses }) => /cache|download-artifact|rust-core/.test(uses ?? '')), id).toEqual([]);
                expect.soft(run, id).not.toContain('CORE_BUILD');
            }
        });

        it('lets release and preview go on after tests that ran and passed, or were skipped as tested', () => {
            for (const id of ['release', 'preview']) {
                expect(condition(id), id).toContain("needs.tests.result == 'success'");
                expect(condition(id), id).toContain("needs.tests.result == 'skipped' && needs.lookup.outputs.tested == 'true'");
            }
        });

        it('lets neither release nor preview go on after tests that failed or were cancelled', () => {
            for (const id of ['release', 'preview']) {
                expect(condition(id), id).toContain('!cancelled()');
                expect(condition(id), id).not.toMatch(/needs\.tests\.result\s*(!=|==)\s*'(failure|cancelled)'/);
                expect(condition(id), id).not.toContain('always()');
            }
        });

        it('previews master on a push to master only', () => {
            expect(condition('preview')).toContain("github.event_name == 'push'");
            expect(condition('preview')).toContain("github.ref == 'refs/heads/master'");
            expect(jobs.preview.needs).toEqual(['lookup', 'tests']);
        });

        it('restores no cache in a job that has secrets', () => {
            for (const id of ['production', 'preview']) {
                expect(steps(id).filter(({ uses }) => uses?.startsWith('actions/cache')), id).toEqual([]);
            }
        });
    });

    describe('the Cloudflare secrets', () => {
        const deploy_jobs = ['production', 'preview'];

        it('are read by jobs of the environment that holds them', () => {
            for (const id of deploy_jobs) {
                expect(jobs[id].environment, id).toBe('cloudflare');
                expect(jobs[id].env, id).toMatchObject({
                    CLOUDFLARE_API_TOKEN: '${{ secrets.CLOUDFLARE_API_TOKEN }}',
                    CLOUDFLARE_ACCOUNT_ID: '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}',
                });
            }
        });

        it('are read by no other job and not at the level of the workflow, where they would be empty', () => {
            expect(JSON.stringify(env)).not.toContain('CLOUDFLARE');
            for (const id of Object.keys(jobs).filter(id => !deploy_jobs.includes(id))) {
                expect(jobs[id].environment, id).toBeUndefined();
                expect(source(id).body, id).not.toContain('CLOUDFLARE');
            }
        });
    });

    describe('PREVIEW_COMMIT', () => {
        const build_line = 'PREVIEW_COMMIT="${GITHUB_SHA::7}" npm run build';

        it('is set on the build line of the preview job', () => {
            const lines = scripts('preview').split('\n').map(line => line.trim());
            expect(lines).toContain(build_line);
        });

        it('is set nowhere in the production job, so production has no banner', () => {
            expect(source('production').body).not.toContain('PREVIEW_COMMIT');
        });

        it('is set in no other job and not at the level of the workflow', () => {
            expect(source('preview').outside).not.toContain('PREVIEW_COMMIT');
        });

        it('is not set in an env of the preview job, where wrangler and every later command would read it', () => {
            for (const { env } of [jobs.preview, ...steps('preview')]) {
                expect(env ?? {}).not.toHaveProperty('PREVIEW_COMMIT');
            }
        });

        it('excludes just the named job when two jobs have the same script', () => {
            const body = 'run: echo PREVIEW_COMMIT';
            const parsed = readWorkflow(`jobs:\n  a:\n    ${body}\n  b:\n    ${body}\n`);
            expect(parsed.source('b').outside).toContain(`a:\n    ${body}`);
            expect(parsed.source('b').outside).not.toContain(`b:\n    ${body}`);
            expect(() => parsed.source('missing')).toThrow();
        });
    });
});
