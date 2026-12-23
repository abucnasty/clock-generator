import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWorkflow } from '../ci/workflow';

const repository = path.resolve(__dirname, '../../..');
const read = (file: string) => readFileSync(path.join(repository, file), 'utf8');
const workflow = readWorkflow(read('.github/workflows/test.yml'));
const changes = workflow.step('changes', 'Files the pull request changes');

type Context = Record<string, string | boolean>;
// what became of the Rust core add-on and module before the jobs that load them
const built = {
    'needs.core-build.result': 'success',
    'needs.changes.outputs.addon-cached': '',
    'needs.wasm-build.result': 'success',
    'needs.changes.outputs.wasm-cached': '',
};
const cached = {
    'needs.core-build.result': 'skipped',
    'needs.changes.outputs.addon-cached': 'true',
    'needs.wasm-build.result': 'skipped',
    'needs.changes.outputs.wasm-cached': 'true',
};
const push = {
    'github.event_name': 'push',
    'github.ref': 'refs/heads/master',
    'github.workflow': workflow.name,
    'github.run_id': '101',
    'github.base_ref': '',
    'github.event.pull_request.draft': false,
    'inputs.generation': false,
};
const release = { ...push, 'github.workflow': 'Release', 'github.run_id': '103', 'inputs.generation': true };
const manual = { ...push, 'github.event_name': 'workflow_dispatch', 'github.run_id': '104', 'inputs.generation': true };
const pr = { ...push, 'github.event_name': 'pull_request', 'github.ref': 'refs/pull/42/merge', 'github.base_ref': 'master' };

// Evaluate the subset of Actions expressions these fields use. An unknown term fails the test.
function evaluate(expression: string, context: Context): string | boolean {
    const read = (term: string): string | boolean => {
        if (term === 'true' || term === 'false') return term === 'true';
        if (/^'[^']*'$/.test(term)) return term.slice(1, -1);
        if (Object.prototype.hasOwnProperty.call(context, term)) return context[term];
        throw new Error(`Unknown workflow term: ${term}`);
    };
    const evaluateTerm = (term: string) => {
        const match = /^(\S+) (==|!=) (.+)$/.exec(term);
        if (!match) return read(term);
        const equal = read(match[1]) === read(match[3]);
        return match[2] === '==' ? equal : !equal;
    };
    const evaluateGroup = (group: string) => group.split(' || ')
        .map(and => and.trim().split(' && ').map(evaluateTerm).reduce((left, right) => left && right))
        .reduce((left, right) => left || right);

    let condition = expression.replace(/!cancelled\(\)/g, 'true')
        .replace(/startsWith\(([\w.]+), '([^']*)'\)/g, (_, term: string, prefix: string) => String(String(read(term)).startsWith(prefix)));
    while (/\([^()]*\)/.test(condition)) {
        condition = condition.replace(/\(([^()]*)\)/g, (_, group: string) => String(evaluateGroup(group)));
    }
    return evaluateGroup(condition);
}

const render = (text: string, context: Context) => text.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression: string) => String(evaluate(expression, context)));

function jobRuns(id: string, context: Context): boolean {
    const condition = (workflow.jobs[id].if ?? 'true').replace(/^\$\{\{\s*|\s*\}\}$/g, '');
    return Boolean(evaluate(condition, context));
}

describe('test.yml on master pushes', () => {
    it('push-routing', () => {
        expect(workflow.on.push).toEqual({ branches: ['master'] });
        const hotfix_push = { ...push, 'github.ref': 'refs/heads/hotfix/1.0.0' };
        const tag_push = { ...push, 'github.ref': 'refs/tags/master' };
        for (const context of [push, release, manual, pr, hotfix_push, tag_push]) {
            const runs_generation = context === push || context === release || context === manual || context === pr;
            expect(jobRuns('changes', context)).toBe(runs_generation);
            expect(jobRuns('generation', context)).toBe(runs_generation);
            expect(render(changes.env!.MASTER_PUSH, context)).toBe(String(context === push));
        }
        const unrequested_release = { ...release, 'inputs.generation': false };
        expect(jobRuns('changes', unrequested_release)).toBe(false);
        expect(jobRuns('generation', unrequested_release)).toBe(false);

        const before_diff = workflow.steps('changes').map(step => step.run).join('\n').split(/git (?:rev-parse|diff)/)[0];
        expect(before_diff).toMatch(/if \[ "\$MASTER_PUSH" = "true" \]; then\s+echo "generation=true" >> "\$GITHUB_OUTPUT"\s+echo .+ >> "\$GITHUB_STEP_SUMMARY"\s+exit 0/);

        const generation_due = { ...built, 'needs.changes.outputs.generation': 'true' };
        for (const context of [push, release, manual, pr]) {
            expect(jobRuns('generation-shards', { ...context, ...generation_due })).toBe(true);
        }
        expect(jobRuns('record-shards', { ...push, ...generation_due })).toBe(false);
        expect(jobRuns('record-shards', { ...pr, ...generation_due })).toBe(true);
    });

    it('draft-same-jobs', () => {
        // No job or step reads the draft state, and marking a draft ready does not start a second run.
        expect(JSON.stringify(workflow.jobs)).not.toMatch(/draft/i);
        expect(workflow.on).toMatchObject({ pull_request: { types: ['opened', 'synchronize', 'reopened'] } });

        const due = {
            'needs.changes.result': 'success',
            'needs.changes.outputs.generation': 'true',
            ...built,
        };
        const draft = { ...pr, 'github.event.pull_request.draft': true };
        for (const id of Object.keys(workflow.jobs).filter(job => job !== 'docs-only')) {
            expect.soft(jobRuns(id, { ...pr, ...due }), `${id} on an open pull request`).toBe(true);
            expect.soft(jobRuns(id, { ...draft, ...due }), `${id} on a draft`).toBe(true);
        }
    });

    const required_checks = {
        unit: 'Unit tests',
        'unit-checks': 'Code checks',
        docs: 'Docs checks',
        core: 'Rust core',
        generation: 'Gen summary',
        ui: 'UI build',
        browser: 'UI browser',
        'ui-samples': 'UI samples',
        record: 'Rec summary',
    };

    it('docs-only-check-names', () => {
        // GitHub shows a skipped job under its name expression, so every required name must come from a job that runs.
        const names = (context: Context) => {
            const own = Object.entries(required_checks).filter(([id]) => jobRuns(id, context)).map(([, name]) => name);
            const stand_ins = jobRuns('docs-only', context) ? workflow.jobs['docs-only'].strategy!.matrix!.check : [];
            return [...own, ...stand_ins].sort();
        };
        const all = Object.values(required_checks).sort();
        expect(workflow.jobs['docs-only'].name).toBe('${{ matrix.check }}');
        expect(names({ ...pr, ...cached, 'needs.changes.outputs.generation': 'false' })).toEqual(all);
        expect(names({ ...pr, ...cached, 'needs.changes.outputs.generation': 'true' })).toEqual(all);
        expect(jobRuns('docs-only', { ...pr, 'needs.changes.outputs.generation': '' })).toBe(false);
        for (const context of [push, release, manual]) {
            expect(jobRuns('docs-only', { ...context, 'needs.changes.outputs.generation': 'true' })).toBe(false);
        }
    });

    it('push-check-names', () => {
        // Include the Rec summary name even when the job is skipped.
        for (const [id, name] of Object.entries(required_checks)) {
            const display_name = workflow.jobs[id].name ?? '';
            expect.soft(render(display_name, push), id).toBe(`Master push / ${name}`);
            for (const context of [pr, manual, release]) {
                expect.soft(render(display_name, context), id).toBe(name);
            }
        }
        expect(jobRuns('record', push)).toBe(false);
    });

    it('push-independent', () => {
        const { concurrency } = workflow;
        const group = (context: Context) => render(concurrency.group, context);
        const next_push = { ...push, 'github.run_id': '102' };
        expect(workflow.on.push).toEqual({ branches: ['master'] });
        expect([push, next_push].map(group)).toEqual(['test-101', 'test-102']);
        expect(group(release)).toBe('test-103');
        expect(group(manual)).toBe('test-104');
        expect(group(pr)).toBe('test-refs/pull/42/merge');
        expect(group({ ...pr, 'github.run_id': '105' })).toBe(group(pr));
        expect(concurrency['cancel-in-progress']).toBe(true);
    });

    it('push-gen-summary', () => {
        const step = workflow.step('generation', 'Result of the generation tests');
        const script = step.run!;
        expect(script).toBeTruthy();

        const run = (context: Context, changes: string, generation: string, shards: string) => {
            const values = {
                ...context,
                'needs.changes.result': changes,
                'needs.changes.outputs.generation': generation,
                'needs.generation-shards.result': shards,
            };
            const env = Object.fromEntries(['CHANGES', 'GENERATION', 'SHARDS']
                .map(key => [key, render(step.env![key], values)]));
            return spawnSync('bash', ['-c', script], {
                encoding: 'utf8',
                env: {
                    ...env,
                    PATH: process.env.PATH,
                    GITHUB_EVENT_NAME: String(context['github.event_name']),
                    GITHUB_STEP_SUMMARY: '/dev/null',
                },
            });
        };

        for (const [changes, generation, shards] of [
            ['failure', 'true', 'success'],
            ['success', '', 'skipped'],
            ['success', 'false', 'skipped'],
            ['success', 'unknown', 'success'],
            ['success', 'true', 'failure'],
            ['success', 'true', 'skipped'],
        ]) {
            const result = run(push, changes, generation, shards);
            const scenario = `changes=${changes}, generation=${generation}, shards=${shards}`;
            expect.soft(result.status, scenario).toBe(1);
            expect.soft(result.stdout, scenario).toContain('::error::');
        }
        expect(run(push, 'success', 'true', 'success').status).toBe(0);
        expect(run(pr, 'success', 'false', 'skipped').status).toBe(0);
    });
});

describe('the compiled Rust core in test.yml', () => {
    const addon_jobs = ['unit-shards', 'generation-shards', 'record-shards', 'ui-samples'];
    const wasm_jobs = ['ui', 'ui-samples', 'browser'];
    const jobs_of_steps = Object.keys(workflow.jobs);
    const due = { ...pr, 'needs.changes.outputs.generation': 'true' };
    const needs = (id: string) => [workflow.jobs[id].needs ?? []].flat();

    it('gives every job that needs another job a status function, or GitHub would skip it with a skipped Core build', () => {
        const without = jobs_of_steps.filter(id => needs(id).length && !/\b(always|cancelled|failure|success)\(\)/.test(workflow.jobs[id].if ?? ''));
        expect(without).toEqual([]);
    });

    it('builds the add-on and module only when the look-up found no entry, and also when nothing was looked up', () => {
        expect(jobRuns('core-build', { ...due, ...cached })).toBe(false);
        expect(jobRuns('core-build', { ...due, ...built })).toBe(true);
        // `changes` was skipped or failed: no output is set
        expect(jobRuns('core-build', { ...pr, ...built, 'needs.changes.outputs.generation': '' })).toBe(true);
        expect(jobRuns('core-build', { ...pr, ...built, 'needs.changes.outputs.generation': 'false' })).toBe(false);

        expect(jobRuns('wasm-build', { ...due, ...cached })).toBe(false);
        expect(jobRuns('wasm-build', { ...due, ...built })).toBe(true);
        expect(jobRuns('wasm-build', { ...pr, ...built, 'needs.changes.outputs.generation': '' })).toBe(true);
        expect(jobRuns('wasm-build', { ...pr, ...built, 'needs.changes.outputs.generation': 'false' })).toBe(false);
    });

    it('starts the jobs that load the add-on after a build or with a cache entry, never after the Rust tests or a failed build', () => {
        for (const id of ['unit-shards', 'generation-shards', 'record-shards']) {
            expect.soft(needs(id), id).toEqual(['changes', 'core-build']);
            expect.soft(jobRuns(id, { ...due, ...built }), id).toBe(true);
            expect.soft(jobRuns(id, { ...due, ...cached }), id).toBe(true);
            expect.soft(jobRuns(id, { ...due, ...cached, 'needs.changes.outputs.addon-cached': '' }), id).toBe(false);
            for (const result of ['failure', 'cancelled']) {
                expect.soft(jobRuns(id, { ...due, ...built, 'needs.core-build.result': result }), `${id} ${result}`).toBe(false);
            }
        }
        expect(needs('ui')).toEqual(['changes', 'wasm-build']);
        expect(needs('browser')).toEqual(['changes', 'wasm-build']);
        expect(needs('ui-samples')).toEqual(['changes', 'core-build', 'wasm-build']);
    });

    it('fails Rust core and UI samples, and does not skip them, when there is no add-on', () => {
        for (const id of ['core', 'ui-samples']) {
            const names = workflow.steps(id).map(step => step.name);
            expect.soft(names.indexOf('The add-on was built or is in the cache'), id).toBeGreaterThan(names.indexOf('Runner'));
            const step = workflow.step(id, 'The add-on was built or is in the cache');
            const status = (context: Context) => {
                expect(jobRuns(id, { ...due, ...context })).toBe(true);
                const env = Object.fromEntries(Object.entries(step.env!).map(([name, value]) => [name, render(value, context)]));
                return spawnSync('bash', ['-c', step.run!], { encoding: 'utf8', env: { ...env, PATH: process.env.PATH } }).status;
            };
            expect.soft(status(built), `${id} built`).toBe(0);
            expect.soft(status(cached), `${id} cached`).toBe(0);
            for (const result of ['failure', 'cancelled', 'skipped']) {
                expect.soft(status({ ...built, 'needs.core-build.result': result }), `${id} ${result}`).toBe(1);
            }
        }
    });

    it('fails the UI jobs, and does not skip them, when there is no WebAssembly module', () => {
        for (const id of wasm_jobs) {
            const names = workflow.steps(id).map(step => step.name);
            expect.soft(names.indexOf('The module was built or is in the cache'), id).toBeGreaterThan(names.indexOf('Runner'));
            const step = workflow.step(id, 'The module was built or is in the cache');
            const status = (context: Context) => {
                expect(jobRuns(id, { ...due, ...context })).toBe(true);
                const env = Object.fromEntries(Object.entries(step.env!).map(([name, value]) => [name, render(value, context)]));
                return spawnSync('bash', ['-c', step.run!], { encoding: 'utf8', env: { ...env, PATH: process.env.PATH } }).status;
            };
            expect.soft(status(built), `${id} built`).toBe(0);
            expect.soft(status(cached), `${id} cached`).toBe(0);
            for (const result of ['failure', 'cancelled', 'skipped']) {
                expect.soft(status({ ...built, 'needs.wasm-build.result': result }), `${id} ${result}`).toBe(1);
            }
        }
    });

    it('fails a job whose cache entry is gone, and takes no entry of a similar key', () => {
        for (const id of addon_jobs) {
            const from_cache = workflow.step(id, 'Rust core add-on from the cache');
            expect.soft(from_cache.with, id).toEqual({
                path: 'clock-generator-core/target/engine-node.node',
                key: '${{ needs.changes.outputs.addon-key }}',
                'fail-on-cache-miss': true,
            });
            expect.soft(evaluate(from_cache.if!, cached), id).toBe(true);
            expect.soft(evaluate(from_cache.if!, built), id).toBe(false);
            const from_run = workflow.step(id, 'Rust core add-on of this run');
            expect.soft(evaluate(from_run.if!, cached), id).toBe(false);
            expect.soft(evaluate(from_run.if!, built), id).toBe(true);
        }
        for (const id of wasm_jobs) {
            const from_cache = workflow.step(id, 'Rust core module from the cache');
            expect.soft(from_cache.with, id).toEqual({
                path: 'clock-generator-ui/src/worker/core/engine_wasm_session.wasm',
                key: '${{ needs.changes.outputs.wasm-key }}',
                'fail-on-cache-miss': true,
            });
            expect.soft(evaluate(from_cache.if!, cached), id).toBe(true);
            expect.soft(evaluate(from_cache.if!, built), id).toBe(false);
            const from_run = workflow.step(id, 'Rust core module of this run');
            expect.soft(from_run.with, id).toEqual({
                name: 'wasm-core-module',
                path: 'clock-generator-ui/src/worker/core',
            });
            expect.soft(evaluate(from_run.if!, cached), id).toBe(false);
            expect.soft(evaluate(from_run.if!, built), id).toBe(true);
        }
    });

    it('saves a build in one job each, after its tests and only under its own key', () => {
        const saves = jobs_of_steps.flatMap(id => workflow.steps(id)
            .filter(step => /^Save the Rust core/.test(step.name ?? '')).map(step => [id, step.name, step.if]));
        expect(saves).toEqual([
            ['core', 'Save the Rust core add-on', "needs.core-build.outputs.same == 'true'"],
            ['ui', 'Save the Rust core module', "needs.wasm-build.outputs.same == 'true'"],
        ]);
        // a step without a status function in its `if` does not run after a failed step
        for (const [id, tests, save] of [['core', 'Tests', 'Save the Rust core add-on'], ['ui', 'Unit tests', 'Save the Rust core module']]) {
            const names = workflow.steps(id).map(step => step.name);
            expect(names.indexOf(tests)).toBeGreaterThan(-1);
            expect(names.indexOf(save)).toBeGreaterThan(names.indexOf(tests));
        }
    });

    it('works out no key for a release, which builds its own', () => {
        const keys = workflow.step('changes', 'Cache keys of the Rust core');
        const due_files = { 'steps.files.outputs.generation': 'true' };
        for (const context of [push, manual, pr]) expect(evaluate(keys.if!, { ...context, ...due_files })).toBe(true);
        expect(evaluate(keys.if!, { ...release, ...due_files })).toBe(false);
        expect(workflow.step('changes', 'Look the Rust core add-on up').with!['lookup-only']).toBe(true);
        expect(workflow.step('changes', 'Look the Rust core module up').with!['lookup-only']).toBe(true);
    });

    it('runs every part of the build script of the UI, which a release runs whole', () => {
        const { scripts } = JSON.parse(read('clock-generator-ui/package.json')) as { scripts: Record<string, string> };
        // a release has no caches of these jobs: its one command installs, compiles, type-checks and bundles everything
        expect(scripts.build).toBe('npm run build:deps && npm run build:core && tsc -b && vite build');
        expect(scripts['build:deps']).toBe('cd ../clock-generator && npm ci && npm run build');
        expect(workflow.step('wasm-build', "Build the Rust core's module")).toMatchObject({
            run: 'npm run build:core', 'working-directory': 'clock-generator-ui',
        });
        for (const id of ['ui', 'browser']) {
            expect.soft(workflow.step(id, 'Install the engine'), id).toMatchObject({ run: 'npm ci', 'working-directory': 'clock-generator' });
            expect.soft(workflow.step(id, 'Build the engine'), id).toMatchObject({ run: 'npm run build', 'working-directory': 'clock-generator' });
        }
        for (const id of wasm_jobs) {
            expect.soft(workflow.steps(id).some(step => step.run === 'npm run build:core'), id).toBe(false);
        }
        // the type check, lint and icon check run once for the commit in Code checks; knip stays in UI build because vite.config.ts reads the WASM module; UI browser bundles it
        expect(workflow.step('unit-checks', 'Type-check the UI')).toMatchObject({
            run: 'npx --no-install tsc -b', 'working-directory': 'clock-generator-ui',
        });
        expect(workflow.step('unit-checks', 'UI lint')).toMatchObject({
            run: 'npm run lint', 'working-directory': 'clock-generator-ui',
        });
        expect(workflow.step('unit-checks', 'UI icons')).toMatchObject({
            run: 'npm run check:icons', 'working-directory': 'clock-generator-ui',
        });
        expect(workflow.steps('unit-checks').some(step => step.run === 'npm run knip' && step['working-directory'] === 'clock-generator-ui')).toBe(false);
        expect(workflow.step('ui', 'Unused files, exports and dependencies').run).toBe('npm run knip');
        const ui_step_names = workflow.steps('ui').map(step => step.name);
        expect(ui_step_names.indexOf('Unused files, exports and dependencies')).toBeGreaterThan(ui_step_names.indexOf('Rust core module of this run'));
        expect(ui_step_names.indexOf('Unused files, exports and dependencies')).toBeGreaterThan(ui_step_names.indexOf('Rust core module from the cache'));
        expect(workflow.step('browser', 'Build the UI').run).toBe('npx --no-install vite build');
        expect(workflow.steps('ui').some(step => step.name === 'Build the UI')).toBe(false);
        expect(read('.github/workflows/release.yml').match(/npm run build$/gm)).toHaveLength(2);
        // Code checks and UI browser run under the same conditions as UI build on PR, hotfix PR, master push and release
        const hotfix_pr = { ...pr, 'github.base_ref': 'hotfix/1.0.0' };
        for (const context of [pr, hotfix_pr, push, release]) {
            const due_context = { ...context, 'needs.changes.outputs.generation': 'true' };
            expect.soft(jobRuns('unit-checks', due_context)).toBe(true);
            expect.soft(jobRuns('browser', due_context)).toBe(true);
            expect.soft(jobRuns('ui', due_context)).toBe(true);
        }
    });

    it('installs packages in the UI jobs only when the cache has none for these lock files', () => {
        for (const id of ['unit-checks', 'ui', 'ui-samples', 'browser']) {
            const steps = workflow.steps(id);
            const installs = steps.filter(step => /\bnpm (?:ci|install)\b/.test(step.run ?? ''));
            expect(installs, id).toHaveLength(2);
            for (const install of installs) {
                const [, modules] = /^steps\.([\w-]+)\.outputs\.cache-hit != 'true'$/.exec(install.if!)!;
                const restore = steps.find(step => step.id === modules)!;
                expect.soft(restore.with!.key, id).toContain('package-lock.json');
                expect.soft(restore.with, id).not.toHaveProperty('restore-keys');
            }
        }
    });

    it('gives Core build its own cargo-addon cache, separate from cargo-test, and saves it on success', () => {
        const addon_cache = workflow.step('core-build', 'Cargo registry and target folder');
        const test_cache = workflow.step('core', 'Cargo registry and target folder');
        const paths = String(addon_cache.with!.path).trim().split('\n').map(line => line.trim());
        expect(addon_cache.uses).toBe('actions/cache@v4');
        expect(addon_cache.with!.key).toMatch(/^cargo-addon-v2-/);
        expect(addon_cache.with!['restore-keys']).toBe('cargo-addon-v2-${{ runner.os }}-');
        expect(paths).toContain('clock-generator-core/target/addon');
        expect(paths).not.toContain('clock-generator-core/target');
        expect(test_cache.with!.key).toMatch(/^cargo-test-/);
    });

    it('omits wasm32-unknown-unknown from native Rust jobs, overrides rust-toolchain.toml, and caches verified toolchains by exact key', () => {
        for (const id of ['core-build', 'core']) {
            const install = workflow.step(id, 'Install Rust');
            const select = workflow.step(id, 'Select Rust');
            const restore = workflow.step(id, 'Restore Rust toolchain');
            const save = workflow.step(id, 'Save Rust toolchain');
            expect.soft(install.run, id).not.toContain('wasm32-unknown-unknown');
            expect.soft(install.run, id).toContain('rustc "+$RUST_VERSION" --version');
            expect.soft(select.run, id).toContain('rustup override set "$RUST_VERSION" --path clock-generator-core');
            expect.soft(restore.with!.key, id).toMatch(/-minimal$/);
            expect.soft(restore.with, id).not.toHaveProperty('restore-keys');
            expect.soft(save.with!.key, id).toBe(restore.with!.key);
            expect.soft(save.if, id).toBe("steps.rust-toolchain.outputs.cache-hit != 'true'");
            const names = workflow.steps(id).map(step => step.name);
            expect.soft(names.indexOf('Save Rust toolchain'), id).toBeGreaterThan(names.indexOf('Install Rust'));
        }
        const wasm_install = workflow.step('wasm-build', 'Install Rust');
        const wasm_restore = workflow.step('wasm-build', 'Restore Rust toolchain');
        const wasm_save = workflow.step('wasm-build', 'Save Rust toolchain');
        expect(wasm_install.run).toContain('--target wasm32-unknown-unknown');
        expect(wasm_install.run).toContain('rustup target list --toolchain "$RUST_VERSION" --installed | grep -qx wasm32-unknown-unknown');
        expect(wasm_restore.with!.key).toMatch(/-wasm$/);
        expect(wasm_restore.with).not.toHaveProperty('restore-keys');
        expect(wasm_save.with!.key).toBe(wasm_restore.with!.key);
        expect(wasm_save.if).toBe("steps.rust-toolchain.outputs.cache-hit != 'true'");
    });

    it('installs the version of rust-toolchain.toml', () => {
        expect(read('clock-generator-core/rust-toolchain.toml')).toContain(`channel = "${workflow.env.RUST_VERSION}"`);
    });
});
