// .github/workflows/release.yml: a job that needs another job has a status function in its `if`. Without one GitHub adds
// `success()`, which is false when a job further up the chain was skipped, and `tests` is skipped when a pull request
// already tested the same tree. Before this check, `production` was skipped on such a release.
// It also checks where the variable `PREVIEW_COMMIT` is set: on the build line of the `preview` job and nowhere else,
// so that the page of the preview has a banner with the commit and the page of production has none.
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const release_yml = path.resolve(__dirname, '../../../.github/workflows/release.yml');

interface Job {
    id: string;
    needs: string[];
    condition: string | undefined;
}

/** The jobs of a workflow with the `needs` and the one-line `if` of each (the file keeps both on one line) */
function jobsOf(text: string): Job[] {
    const jobs: Job[] = [];
    let in_jobs = false;
    for (const line of text.split('\n')) {
        if (/^jobs:\s*$/.test(line)) {
            in_jobs = true;
            continue;
        }
        if (!in_jobs) continue;
        if (/^\S/.test(line) && !line.startsWith('#')) break;
        const id = /^ {2}([\w-]+):\s*$/.exec(line);
        if (id) {
            jobs.push({ id: id[1], needs: [], condition: undefined });
            continue;
        }
        const job = jobs[jobs.length - 1];
        const needs = /^ {4}needs:\s*(.*)$/.exec(line);
        if (job && needs) job.needs = needs[1].replace(/[[\]]/g, '').split(',').map(name => name.trim()).filter(Boolean);
        const condition = /^ {4}if:\s*(.*)$/.exec(line);
        if (job && condition) job.condition = condition[1];
    }
    return jobs;
}

/** The text of one job: from its `  <id>:` line to the next job's line, or to the end of the file */
function jobBody(text: string, id: string): string {
    const lines = text.split('\n');
    const start = lines.findIndex(line => line === `  ${id}:`);
    if (start < 0) return '';
    const next = lines.findIndex((line, index) => index > start && /^ {2}[\w-]+:\s*$/.test(line));
    return lines.slice(start, next < 0 ? undefined : next).join('\n');
}

/** The jobs that need another job and have no status function in their `if` */
function withoutStatusFunction(jobs: Job[]): string[] {
    return jobs
        .filter(job => job.needs.length > 0)
        .filter(job => !job.condition || !/\b(always|cancelled|failure|success)\(\)/.test(job.condition))
        .map(job => job.id);
}

describe('release.yml', () => {
    const jobs = jobsOf(fs.readFileSync(release_yml, 'utf8'));

    it('reads the jobs it is meant to have', () => {
        expect(jobs.map(job => job.id)).toEqual(['lookup', 'tests', 'release', 'production', 'preview']);
        expect(jobs.find(job => job.id === 'production')?.needs).toEqual(['release']);
    });

    it('gives every job that needs another job a status function in its if', () => {
        expect(withoutStatusFunction(jobs)).toEqual([]);
    });

    it('runs production only when release succeeded', () => {
        const condition = jobs.find(job => job.id === 'production')?.condition ?? '';
        expect(condition).toContain("needs.release.result == 'success'");
    });

    it('finds a job that GitHub would skip after a skipped job further up', () => {
        const before = [
            '    needs: release',
            "    if: needs.release.outputs.released == 'true'",
        ].join('\n');
        const parsed = jobsOf(`jobs:\n  production:\n${before}\n`);
        expect(withoutStatusFunction(parsed)).toEqual(['production']);
    });

    describe('a release of the generator alone', () => {
        const text = fs.readFileSync(release_yml, 'utf8');
        const find = jobBody(text, 'release');
        const [, after_find] = find.split('- name: Find what is new');
        const find_step = (after_find ?? '').split('- name: Create GitHub Release')[0];

        it('reads no removed file, calls no mod workflow, queries no portal and uploads no mod', () => {
            expect(text).not.toMatch(/sidecar|portal|FACTORIO_MOD_API_KEY|publish-/i);
            expect(text).not.toMatch(/uses:\s*\.\/\.github\/workflows\/(?!test\.yml)/);
        });

        it('refuses a merge whose generator version already has a release', () => {
            expect(find_step).toContain('gh release view "v$VERSION"');
            expect(find_step).toContain('Nothing to release');
            expect(find_step).toContain('exit 1');
        });

        it('makes the tag and the release only for a new generator version, and says so in its output', () => {
            expect(find_step).toContain('echo "generator=true" >> "$GITHUB_OUTPUT"');
            expect(find).toContain("if: steps.new.outputs.generator == 'true'");
            expect(find).toContain('gh release create "v$VERSION"');
            expect(find).toContain('released: ${{ steps.release.outputs.released }}');
        });

        it('checks that the engine and the UI have the same version', () => {
            expect(find).toContain('versions differ: clock-generator $GENERATOR, clock-generator-ui $UI');
        });

        it('stays behind the gate of release and hotfix merges', () => {
            expect(find).toContain('.github/scripts/release-gate.sh');
            for (const step of ['Check versions are in sync', 'Find what is new']) {
                const body = find.split(`- name: ${step}`)[1] ?? '';
                expect(body.split('\n      - name:')[0], step).toContain("if: steps.gate.outputs.release == 'true'");
            }
        });

        it('deploys production from the released tag, or from the latest tag on a run by hand', () => {
            const production = jobBody(text, 'production');
            expect(production).toContain("needs.release.outputs.released == 'true'");
            expect(production).toContain("github.event_name == 'workflow_dispatch'");
            expect(production).toContain('releases/latest');
            expect(production).toContain('wrangler deploy');
        });
    });

    describe('the tests and the tested tree', () => {
        const text = fs.readFileSync(release_yml, 'utf8');
        const jobs = jobsOf(text);
        const condition = (id: string) => jobs.find(job => job.id === id)?.condition ?? '';

        it('skips the tests only for a tree that a pull request tested', () => {
            expect(condition('tests')).toContain("needs.lookup.outputs.tested != 'true'");
            expect(jobBody(text, 'lookup')).toContain('.github/scripts/tested-tree.sh');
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
            expect(jobs.find(job => job.id === 'preview')?.needs).toEqual(['lookup', 'tests']);
        });
    });

    describe('PREVIEW_COMMIT', () => {
        const text = fs.readFileSync(release_yml, 'utf8');
        const build_line = 'PREVIEW_COMMIT="${GITHUB_SHA::7}" npm run build';

        it('is set on the build line of the preview job', () => {
            const lines = jobBody(text, 'preview').split('\n').map(line => line.trim());
            expect(lines).toContain(build_line);
        });

        it('is set nowhere in the production job, so production has no banner', () => {
            expect(jobBody(text, 'production')).not.toContain('PREVIEW_COMMIT');
        });

        it('is set in no other job and not at the level of the workflow', () => {
            const outside = text.replace(jobBody(text, 'preview'), '');
            expect(outside).not.toContain('PREVIEW_COMMIT');
        });

        it('is not set in an env of the preview job, where wrangler and every later command would read it', () => {
            const env_lines = jobBody(text, 'preview').split('\n').filter(line => /^\s*PREVIEW_COMMIT:/.test(line));
            expect(env_lines).toEqual([]);
        });

        it('cuts a job out of a workflow by its line', () => {
            const parsed = ['jobs:', '  a:', '    run: one', '  b:', '    run: two', ''].join('\n');
            expect(jobBody(parsed, 'a')).toBe('  a:\n    run: one');
            expect(jobBody(parsed, 'b')).toBe('  b:\n    run: two\n');
            expect(jobBody(parsed, 'c')).toBe('');
        });
    });
});
