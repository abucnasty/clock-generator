import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { readWorkflow } from '../ci/workflow';
import { python } from './python';

const repository = path.resolve(__dirname, '../../..');
const read = (file: string) => readFileSync(path.join(repository, file), 'utf8');
const workflow = readWorkflow(read('.github/workflows/test.yml'));
// the action each job takes the compiled Rust core with
const action = parse(read('.github/actions/rust-core/action.yml')) as {
    outputs: Record<string, { value: string }>;
    runs: { steps: { name: string; id?: string; if?: string; uses?: string; run?: string; 'continue-on-error'?: boolean; env?: Record<string, string>; with?: Record<string, string> }[] };
};
const actionStep = (name: string) => action.runs.steps.find(step => step.name === name)!;

type Context = Record<string, string | boolean>;
const push = {
    'github.event_name': 'push',
    'github.ref': 'refs/heads/master',
    'github.workflow': workflow.name,
    'github.run_id': '101',
    'github.base_ref': '',
    'github.event.pull_request.draft': false,
    'inputs.generation': false,
    'inputs.quick_core': false,
};
const release = { ...push, 'github.workflow': 'Release', 'github.run_id': '103', 'inputs.generation': true };
const manual = { ...push, 'github.event_name': 'workflow_dispatch', 'github.run_id': '104', 'inputs.generation': true };
const pr = { ...push, 'github.event_name': 'pull_request', 'github.ref': 'refs/pull/42/merge', 'github.base_ref': 'master' };
const prod_pr = { ...pr, 'github.base_ref': 'prod' };
const branch_manual = { ...manual, 'github.ref': 'refs/heads/chore/x' };
/** The way a run compiles the Rust core */
const simulatorBuild = (context: Context) => render(workflow.env.SIMULATOR_BUILD, context);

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

    let condition = expression.replace(/!cancelled\(\)|\balways\(\)/g, 'true')
        .replace(/contains\(([\w.]+), '([^']*)'\)/g, (_, term: string, part: string) => String(String(read(term)).includes(part)))
        .replace(/startsWith\(([\w.]+), '([^']*)'\)/g, (_, term: string, prefix: string) => String(String(read(term)).startsWith(prefix)));
    while (/\([^()]*\)/.test(condition)) {
        condition = condition.replace(/\(([^()]*)\)/g, (_, group: string) => String(evaluateGroup(group)));
    }
    return evaluateGroup(condition);
}

const render = (text: string, context: Context) => text.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression: string) => String(evaluate(expression, context)));

const unwrap = (expression: string) => expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '');

function jobRuns(id: string, context: Context): boolean {
    return Boolean(evaluate(unwrap(workflow.jobs[id].if ?? 'true'), context));
}

const needs = (id: string) => [workflow.jobs[id].needs ?? []].flat();
// the jobs that end early when a pull request changes documentation only, and the jobs that tell what became of the shards
const suites = ['unit-shards', 'unit-checks', 'core', 'generation-shards', 'record-shards', 'ui-shards', 'ui-samples-shards', 'browser-shards'];
const summaries: Record<string, string[]> = {
    unit: ['unit-shards', 'unit-checks'],
    generation: ['generation-shards'],
    record: ['record-shards'],
    ui: ['ui-shards'],
    'ui-samples': ['ui-samples-shards'],
    browser: ['browser-shards'],
};

describe('test.yml on master pushes', () => {
    it('push-routing', () => {
        expect(workflow.on.push).toEqual({ branches: ['master'] });
        const branch_push = { ...push, 'github.ref': 'refs/heads/hotfix/1.0.0' };
        const branch_pr = { ...pr, 'github.base_ref': 'hotfix/1.0.0' };
        const tag_push = { ...push, 'github.ref': 'refs/tags/master' };
        const unrequested_release = { ...release, 'inputs.generation': false };
        for (const context of [push, release, manual, pr, prod_pr, branch_push, branch_pr, tag_push, unrequested_release]) {
            const runs_generation = [push, release, manual, pr, prod_pr].includes(context);
            const runs_record = [pr, prod_pr].includes(context);
            for (const id of Object.keys(workflow.jobs)) {
                const due = id === 'record-after-merge' ? context === push : id.startsWith('generation') ? runs_generation : id.startsWith('record') ? runs_record : true;
                expect.soft(jobRuns(id, context), `${id} ${JSON.stringify(context)}`).toBe(due);
            }
        }
    });

    it('draft-same-jobs', () => {
        // No job or step reads the draft state, and marking a draft ready does not start a second run.
        expect(JSON.stringify(workflow.jobs)).not.toMatch(/draft/i);
        expect(workflow.on).toMatchObject({ pull_request: { types: ['opened', 'synchronize', 'reopened'] } });

        for (const id of Object.keys(workflow.jobs)) {
            expect.soft(jobRuns(id, pr), id).toBe(id !== 'record-after-merge');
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

    it('reports every required name from a job that always runs on a pull request, under its own name', () => {
        // GitHub shows a skipped job under its name expression and counts it as passed
        for (const [id, name] of Object.entries(required_checks)) {
            for (const context of [pr, prod_pr]) {
                expect.soft(jobRuns(id, context), id).toBe(true);
                expect.soft(render(workflow.jobs[id].name ?? '', context), id).toBe(name);
            }
            // a name of two jobs would let one hide the other
            expect.soft(Object.values(workflow.jobs).filter(job => job.name === workflow.jobs[id].name), id).toHaveLength(1);
        }
    });

    it('ends each suite after its first steps when only documentation changed, and skips no step for any other answer', () => {
        for (const id of [...suites, 'record']) {
            const steps = workflow.steps(id);
            const due = steps.findIndex(step => step.id === 'due');
            expect.soft(steps[due]?.run, id).toBe('"$GITHUB_WORKSPACE/.github/scripts/job-due.sh"');
            // the script reads the parents of the merge commit
            const checkout = steps.findIndex(step => step.uses === 'actions/checkout@v7');
            expect.soft(checkout, id).toBeGreaterThan(-1);
            expect.soft(checkout, id).toBeLessThan(due);
            expect.soft(steps[checkout].with, id).toEqual({ 'fetch-depth': 2 });
            expect.soft(steps.slice(0, due).some(step => step.if), id).toBe(false);
            for (const step of steps.slice(due + 1)) {
                if (step.name === 'Peak memory and processor time') continue;
                const label = `${id} / ${step.name ?? step.uses}`;
                const terms = (step.if ?? '').split(' && ');
                expect.soft(terms.some(term => /^steps\.due\.outputs\.due (!= 'false'|== 'true')$/.test(term)), label).toBe(true);
                expect.soft(step.if, label).not.toContain('||');
            }
        }
    });

    it('push-check-names', () => {
        // Include the Rec summary name even when the job is skipped.
        for (const [id, name] of Object.entries(required_checks)) {
            const display_name = workflow.jobs[id].name ?? '';
            expect.soft(render(display_name, push), id).toBe(`Master push / ${name}`);
            for (const context of [pr, prod_pr, manual, release]) {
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

    it('fails a summary unless every job it stands for ended with success', () => {
        const names: Record<string, string> = {
            unit: 'Result of the unit tests', generation: 'Result of the generation tests', record: 'Result of the shards',
            ui: 'Result of the unit tests of the page', 'ui-samples': 'Result of the sample tests of the page', browser: 'Result of the browser checks',
        };
        for (const [id, jobs] of Object.entries(summaries)) {
            expect(needs(id)).toEqual(jobs);
            // the condition holds when a job before it failed, was cancelled or was skipped: GitHub adds no success() to it
            expect(workflow.jobs[id].if).toContain('!cancelled()');
            expect(workflow.steps(id)[0].name).toBe(names[id]);
            const step = workflow.step(id, names[id]);
            const run = (results: string[]) => {
                const context = Object.fromEntries(jobs.map((job, index) => [`needs.${job}.result`, results[index]]));
                const env = Object.fromEntries(Object.entries(step.env!).map(([key, value]) => [key, render(value, context)]));
                return spawnSync('bash', ['-c', step.run!], { encoding: 'utf8', env: { ...env, PATH: process.env.PATH, GITHUB_STEP_SUMMARY: '/dev/null' } });
            };
            expect(run(jobs.map(() => 'success')).status, id).toBe(0);
            for (const bad of jobs) for (const result of ['failure', 'cancelled', 'skipped', '']) {
                const done = run(jobs.map(job => job === bad ? result : 'success'));
                expect.soft(done.status, `${id}: ${bad} ${result}`).toBe(1);
                expect.soft(done.stdout, `${id}: ${bad} ${result}`).toContain('::error::');
            }
        }
    });

    it('runs each suite in two shards that take one part of it each, and starts the next run with the durations of the same part', () => {
        const part = '${{ matrix.shard }}/${{ strategy.job-total }}';
        const runs: Record<string, [step: string, option: string, durations?: string]> = {
            'unit-shards': ['Unit tests', `--shard=${part}`, 'Durations of the last unit tests'],
            'generation-shards': ['Generation tests', `--shard=${part}`, 'Durations of the last generation tests'],
            'record-shards': ['Generate the jobs of the shard', `--shard ${part}`],
            'ui-shards': ['Unit tests', `npm run test:fast -- --shard=${part}`, 'Durations of the last unit tests'],
            'ui-samples-shards': ['Sample tests', `npm run test:samples -- --shard=${part}`, 'Durations of the last sample tests'],
            'browser-shards': ['Generate in a browser', `npm run test:browser -- --part ${part}`],
        };
        const sharded = Object.keys(workflow.jobs).filter(id => workflow.jobs[id].strategy);
        expect(sharded.sort()).toEqual(Object.keys(runs).sort());
        for (const [id, [step, option, durations]] of Object.entries(runs)) {
            // a shard that is cancelled by the failure of the other would hide its own failures
            expect.soft(workflow.jobs[id].strategy, id).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2] } });
            expect.soft(workflow.jobs[id].name, id).toContain(part);
            expect.soft(workflow.step(id, step).run, id).toContain(option);
            if (!durations) continue;
            const cache = workflow.step(id, durations).with!;
            expect.soft(cache['restore-keys'], id).toMatch(/-shard-durations-\$\{\{ strategy\.job-total \}\}-\$\{\{ matrix\.shard \}\}-$/);
            expect.soft(cache.key, id).toBe(`${cache['restore-keys']}\${{ github.run_id }}-\${{ github.run_attempt }}`);
        }
        const series = Object.entries(runs).flatMap(([id, [, , durations]]) => durations ? [workflow.step(id, durations).with!['restore-keys']] : []);
        expect(new Set(series).size).toBe(series.length);
    });

    it('runs the summary of the shards wherever the shards run, and nowhere else', () => {
        for (const context of [push, release, manual, pr, prod_pr, { ...pr, 'github.base_ref': 'feature/x' }, { ...manual, 'inputs.generation': false }]) {
            for (const [id, jobs] of Object.entries(summaries)) for (const job of jobs) {
                expect.soft(jobRuns(job, context), job).toBe(jobRuns(id, context));
            }
        }
    });
});

describe('the recorded builds in test.yml', () => {
    const script = '"$GITHUB_WORKSPACE/.github/scripts/record-builds.sh"';
    const builds = '--builds "${{ steps.builds.outputs.builds }}"';

    it('asks the merge commit which builds a pull request generates, and gives each step of the shards and the summary that answer', () => {
        for (const id of ['record-shards', 'record']) {
            const steps = workflow.steps(id);
            const asked = steps.findIndex(step => step.id === 'builds');
            expect.soft(steps[asked], id).toMatchObject({ run: script, if: "steps.due.outputs.due != 'false'" });
            const users = steps.map((step, index) => /blast\.sh (run|record)|shard\.py/.test(step.run ?? '') ? index : -1).filter(index => index >= 0);
            expect.soft(users, id).toHaveLength(id === 'record' ? 2 : 1);
            for (const index of users) {
                expect.soft(index, id).toBeGreaterThan(asked);
                expect.soft(steps[index].run, id).toContain(builds);
            }
        }
        // the never-worse rule reads two committed records: nothing is left out of it
        expect(workflow.step('record', 'Never worse').run).toContain('record.py worse --base');
        expect(workflow.step('record', 'Never worse').run).not.toMatch(/builds|after-merge/);
    });

    it('generates the builds that were left out on each push to master, compiled the shipping way, and checks them as the summary does', () => {
        const id = 'record-after-merge';
        expect(simulatorBuild(push)).toBe('shipping');
        expect(workflow.jobs[id].env).toEqual(workflow.jobs['record-shards'].env);
        const names = workflow.steps(id).map(step => step.name);
        expect(workflow.step(id, 'Generate the builds').run).toContain('blast.sh run .. "$RUNNER_TEMP/blast-jobs" --no-store --no-build --builds after-merge');
        const check = workflow.step(id, 'Check the record');
        expect(check.run).toBe(workflow.step('record', 'Check the record').run!.replace(builds, '--builds after-merge'));
        expect(names.indexOf('Check the record')).toBeGreaterThan(names.indexOf('Generate the builds'));
        for (const step of workflow.steps(id)) expect.soft(step, step.name).not.toHaveProperty('continue-on-error');
        for (const name of ['Generate the builds', 'Check the record']) expect.soft(workflow.step(id, name).if, name).toBeUndefined();
    });

    it('names the job and its files so that no required check and no summary takes them for its own', () => {
        const name = workflow.jobs['record-after-merge'].name!;
        expect(name).toMatch(/^Master push \/ [^$]+$/);
        for (const context of [pr, push]) {
            const others = Object.keys(workflow.jobs).filter(id => id !== 'record-after-merge').map(id => render(workflow.jobs[id].name!.replace(/\$\{\{ (matrix|strategy)\..*?\}\}/g, 'n'), context));
            expect(others).not.toContain(name);
        }
        const pattern = String(workflow.steps('record').find(step => step.uses?.startsWith('actions/download-artifact'))!.with!.pattern);
        expect(pattern).toBe('record-jobs-*');
        expect(workflow.step('record-after-merge', 'Job files').with!.name).toBe('after-merge-jobs');
        expect(workflow.step('record-shards', 'Job files').with!.name).toBe('record-jobs-${{ matrix.shard }}');
    });
});

describe('the compiled Rust core in test.yml', () => {
    const loads: Record<string, string> = {
        'unit-shards': 'addon', core: 'addon', 'generation-shards': 'addon', 'record-shards': 'addon',
        'ui-shards': 'wasm', 'browser-shards': 'wasm', 'ui-samples-shards': 'addon wasm', 'record-after-merge': 'addon',
    };
    const wasm_jobs = Object.keys(loads).filter(id => loads[id].includes('wasm'));
    // the first step of each job that uses the core
    const uses_core: Record<string, string> = {
        'unit-shards': 'Unit tests', core: 'Save the Rust core add-on', 'generation-shards': 'Generation tests',
        'record-shards': 'Generate the jobs of the shard', 'ui-shards': 'Unused files, exports and dependencies', 'browser-shards': 'Build the UI',
        'ui-samples-shards': 'Sample tests', 'record-after-merge': 'Generate the builds',
    };

    it('lets no job wait for another, except the summaries, which hold no machine while they wait', () => {
        // jobs that wait while they run could take all machines, and what they wait for would never start
        expect(Object.keys(workflow.jobs).filter(id => needs(id).length)).toEqual(Object.keys(summaries));
        expect(Object.keys(workflow.jobs).sort()).toEqual([...suites, ...Object.keys(summaries), 'docs', 'record-after-merge'].sort());
        const text = JSON.stringify([workflow.jobs, action]);
        expect(text).not.toMatch(/gh api|gh run|actions\/runs/);
        // only the record summary takes files of other jobs, and it follows them
        expect(Object.keys(workflow.jobs).filter(id => workflow.steps(id).some(step => step.uses?.startsWith('actions/download-artifact')))).toEqual(['record']);
        for (const [id, job] of Object.entries(workflow.jobs)) expect.soft(job, id).toHaveProperty('timeout-minutes');
    });

    it('takes the core in each job that loads it, and waits for it before its first use', () => {
        for (const [id, load] of Object.entries(loads)) {
            const names = workflow.steps(id).map(step => step.name);
            expect.soft(workflow.step(id, 'Rust core'), id).toMatchObject({ uses: './.github/actions/rust-core', with: { load } });
            const ready = workflow.step(id, 'Rust core is ready');
            expect.soft(ready.run, id).toMatch(new RegExp(`/rust-core\\.sh"? ready ${load}$`));
            // no other condition: a cached build is checked too, and a failed compile fails the job
            expect.soft(ready.if, id).toBe(id === 'record-after-merge' ? undefined : "steps.due.outputs.due != 'false'");
            expect.soft(ready, id).not.toHaveProperty('continue-on-error');
            expect.soft(names.indexOf('Rust core'), id).toBeGreaterThan(-1);
            expect.soft(names.indexOf('Rust core is ready'), id).toBeGreaterThan(names.indexOf('Rust core'));
            expect.soft(names.indexOf(uses_core[id]), id).toBeGreaterThan(names.indexOf('Rust core is ready'));
        }
        const loading = Object.keys(workflow.jobs).filter(id => workflow.steps(id).some(step => step.uses === './.github/actions/rust-core'));
        expect(loading.sort()).toEqual(Object.keys(loads).sort());
        expect(workflow.steps('unit-shards').find(step => step.name === 'Unit tests')!.env).toEqual({ CLOCK_CORE_REQUIRED: '1' });
    });

    it('compiles the quick way on a pull request into master only, and by hand where that is asked for away from master and prod', () => {
        const asked = { 'inputs.quick_core': true };
        for (const context of [pr, { ...branch_manual, ...asked }]) {
            expect.soft(simulatorBuild(context), JSON.stringify(context)).toBe('quick');
        }
        for (const context of [
            prod_pr, { ...pr, 'github.base_ref': 'feature/x' }, push, manual, branch_manual, { ...manual, ...asked }, { ...manual, ...asked, 'github.ref': 'refs/heads/prod' }, { ...push, ...asked }, release,
            // a release of prod, a release run by hand, and any call by a pull request of another workflow
            { ...release, 'github.ref': 'refs/heads/prod' }, { ...release, 'github.event_name': 'workflow_dispatch' }, { ...pr, 'github.workflow': 'Release' },
        ]) {
            expect.soft(simulatorBuild(context), JSON.stringify(context)).toBe('shipping');
        }
        const dispatch = (workflow.on as unknown as { workflow_dispatch: { inputs: Record<string, unknown> } }).workflow_dispatch;
        expect(dispatch.inputs.quick_core).toMatchObject({ type: 'boolean', default: false });
    });

    it('records the tested tree only in a run that started with the base prod and compiled the shipping way', () => {
        const names = ['Record the tested tree', 'Upload the tested tree'];
        expect(Object.keys(workflow.jobs).filter(id => workflow.steps(id).some(step => /tested-/.test(String(step.with?.name))))).toEqual(['docs']);
        // the job runs on every pull request
        expect(workflow.jobs.docs.if).toBeUndefined();
        expect(workflow.steps('docs').find(step => step.uses?.startsWith('actions/checkout@'))!.with).toEqual({ 'fetch-depth': 2 });
        const records = (context: Context, build = simulatorBuild(context)) => names.map(name => evaluate(workflow.step('docs', name).if!, { ...context, 'env.SIMULATOR_BUILD': build }));
        expect(records(prod_pr)).toEqual([true, true]);
        // `pr` is also the run of a pull request that got the base prod after it: a run keeps the base it started with
        for (const context of [pr, { ...pr, 'github.base_ref': 'feature/x' }, push, manual, release, { ...release, 'github.ref': 'refs/heads/prod' }]) {
            expect.soft(records(context), JSON.stringify(context)).toEqual([false, false]);
        }
        // the way of compiling decides by itself: were such a pull request compiled quickly one day, it would leave no artifact
        expect(records(prod_pr, 'quick')).toEqual([false, false]);
        // the name that tested-tree.sh looks for, which no artifact of a quick run and none of the time before the two ways has
        const upload = workflow.step('docs', 'Upload the tested tree');
        expect(upload.uses).toBe('actions/upload-artifact@v7');
        const name = render(String(upload.with!.name), { 'env.SIMULATOR_BUILD': simulatorBuild(prod_pr), 'env.tree': '$TREE' });
        expect(name).toBe('tested-shipping-tree-$TREE');
        expect(read('.github/scripts/tested-tree.sh')).toContain(`local name=${name} `);
    });

    it('gives the record jobs no variable that the key of a blast refuses', () => {
        // key.py stops a blast under a CLOCK_* or CORE_* variable it does not know, and no other run would show it before the merge
        const key = (env: Record<string, string>) => spawnSync(python, [path.join(repository, 'clock-generator/scripts/blast/key.py'), '--env'], { encoding: 'utf8', env });
        for (const context of [pr, prod_pr, push]) {
            // the value of a variable does not matter to the refusal, but the real one of the way of compiling is there
            const env = { ...workflow.env, SIMULATOR_BUILD: simulatorBuild(context) };
            for (const id of context === push ? ['record-after-merge'] : ['record-shards', 'record']) {
                const job_env = { ...env, ...workflow.jobs[id].env };
                for (const step of [{ env: {} }, ...workflow.steps(id)]) {
                    const done = key({ ...job_env, ...step.env });
                    expect.soft(done.stderr, id).toBe('');
                    expect.soft(done.status, id).toBe(0);
                }
                // what a step writes there reaches each later step, and would not be in the variables above
                expect.soft(JSON.stringify(workflow.steps(id)), id).not.toContain('GITHUB_ENV');
            }
        }
        for (const file of ['.github/actions/rust-core/action.yml', '.github/scripts/rust-core.sh', '.github/scripts/core-cache-key.sh', '.github/scripts/job-due.sh', '.github/scripts/runner-usage.sh']) {
            expect.soft(read(file), file).not.toContain('GITHUB_ENV');
        }
        // the rule itself: the script does refuse such a name
        expect(key({ ...workflow.env, CORE_SOMETHING: '1' }).stderr).toContain('CORE_SOMETHING is set');
    });

    it('sets the way in one place, and no workflow changes what cargo does by itself', () => {
        const files = ['test', 'release', 'preview-release'].map(name => `.github/workflows/${name}.yml`);
        expect(files.map(file => read(file).match(/^\s*SIMULATOR_BUILD:/gm)?.length ?? 0)).toEqual([1, 0, 0]);
        for (const file of [...files, '.github/actions/rust-core/action.yml']) {
            expect.soft(read(file), file).not.toMatch(/CARGO_|RUSTFLAGS|quick-core|--local|build:core\S*:local/);
        }
        // what ships is compiled from these lines
        const release_profile = /\[profile\.release\]\n((?:.+\n)+)/.exec(read('clock-generator-core/Cargo.toml'))![1];
        expect(release_profile).toContain('lto = true\n');
        expect(release_profile).toContain('codegen-units = 1\n');
        expect(read('clock-generator-core/Cargo.toml')).toContain('[profile.addon]\ninherits = "release"\npanic = "unwind"\n\n');
    });

    /** Runs the step that works out the keys, with a script in place of the real one that answers with its arguments */
    const outputs = (load: string, build: string) => {
        const dir = mkdtempSync(path.join(tmpdir(), 'cache-keys-'));
        try {
            mkdirSync(path.join(dir, '.github/scripts'), { recursive: true });
            writeFileSync(path.join(dir, '.github/scripts/core-cache-key.sh'), '#!/bin/sh\necho "$1-$2-$3"\n', { mode: 0o755 });
            const env = { PATH: process.env.PATH, GITHUB_WORKSPACE: dir, GITHUB_OUTPUT: path.join(dir, 'output'), LOAD: load, SIMULATOR_BUILD: build };
            const done = spawnSync('bash', ['-e', '-c', actionStep('Cache keys').run!], { encoding: 'utf8', env });
            expect(done.status).toBe(0);
            return readFileSync(path.join(dir, 'output'), 'utf8').trim().split('\n');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    };

    it('lets a run that compiles the shipping way ask for shipping builds only', () => {
        expect(outputs('addon wasm', 'shipping')).toEqual(['addon=key-addon-shipping', 'wasm=key-wasm-shipping']);
        // a pull request knows the shipping build of master by its own key, and keeps its quick build under another
        expect(outputs('addon wasm', 'quick')).toEqual([
            'addon=key-addon-quick', 'shipping-addon=key-addon-shipping', 'wasm=key-wasm-quick', 'shipping-wasm=key-wasm-shipping',
        ]);
        expect(outputs('wasm', 'quick')).toEqual(['wasm=key-wasm-quick', 'shipping-wasm=key-wasm-shipping']);
    });

    it('compiles exactly what the cache did not give', () => {
        const compile = actionStep('Compile what the cache does not have');
        expect(compile.if).toBeUndefined();
        expect(compile.run).toBe('"$GITHUB_WORKSPACE/.github/scripts/rust-core.sh" start $ADDON $WASM');
        const compiled = (load: string, addon: string, wasm: string, shipping_addon = '', shipping_wasm = '') => {
            const context = {
                'inputs.load': load, 'steps.addon.outputs.cache-hit': addon, 'steps.wasm.outputs.cache-hit': wasm,
                'steps.shipping-addon.outputs.cache-hit': shipping_addon, 'steps.shipping-wasm.outputs.cache-hit': shipping_wasm,
            };
            return `${render(compile.env!.ADDON, context)} ${render(compile.env!.WASM, context)}`.trim();
        };
        // a miss, an entry that is gone, a run without a key and a cache that did not answer all leave the output empty or `false`
        for (const miss of ['', 'false']) {
            expect(compiled('addon', miss, '')).toBe('addon');
            expect(compiled('wasm', '', miss)).toBe('wasm');
            expect(compiled('addon wasm', miss, miss)).toBe('addon wasm');
            expect(compiled('addon wasm', 'true', miss)).toBe('wasm');
            expect(compiled('addon wasm', miss, 'true')).toBe('addon');
        }
        expect(compiled('addon', 'true', '')).toBe('');
        expect(compiled('wasm', '', 'true')).toBe('');
        expect(compiled('addon wasm', 'true', 'true')).toBe('');
        // the shipping build of master serves a pull request that has none of its own
        expect(compiled('addon wasm', '', '', 'true', 'true')).toBe('');
        expect(compiled('addon wasm', '', 'false', 'true', 'false')).toBe('wasm');
        expect(compiled('addon wasm', 'false', '', 'false', 'true')).toBe('addon');
    });

    it('looks up the exact key only, and none for a release, which builds its own', () => {
        const keys = actionStep('Cache keys');
        for (const context of [push, manual, pr]) expect(evaluate(keys.if!, context)).toBe(true);
        expect(evaluate(keys.if!, release)).toBe(false);
        expect(keys['continue-on-error']).toBe(true);
        for (const [name, kind, file] of [
            ['Add-on from the cache', 'addon', 'clock-generator-core/target/engine-node.node'],
            ['Module from the cache', 'wasm', 'clock-generator-ui/src/worker/core/engine_wasm_session.wasm'],
        ]) {
            const restore = actionStep(name);
            expect(restore.uses).toBe('actions/cache/restore@v6');
            expect(restore.with).toEqual({ path: file, key: `\${{ steps.keys.outputs.${kind} }}` });
            const context = { 'inputs.load': 'addon wasm', [`steps.keys.outputs.${kind}`]: 'some-key', [`steps.shipping-${kind}.outputs.cache-hit`]: '' };
            expect(evaluate(restore.if!, context)).toBe(true);
            expect(evaluate(restore.if!, { ...context, [`steps.keys.outputs.${kind}`]: '' })).toBe(false);
            // the shipping build is there already: a quick one must not take its place
            expect(evaluate(restore.if!, { ...context, [`steps.shipping-${kind}.outputs.cache-hit`]: 'true' })).toBe(false);

            const shipping = actionStep(`Shipping ${name.toLowerCase()}`);
            expect(shipping).toMatchObject({ id: `shipping-${kind}`, uses: 'actions/cache/restore@v6', with: { path: file, key: `\${{ steps.keys.outputs.shipping-${kind} }}` } });
            expect(shipping.with).not.toHaveProperty('restore-keys');
            expect(action.runs.steps.indexOf(shipping)).toBeLessThan(action.runs.steps.indexOf(restore));
            for (const key of ['', 'some-key']) {
                expect(evaluate(shipping.if!, { 'inputs.load': 'addon wasm', [`steps.keys.outputs.shipping-${kind}`]: key })).toBe(key !== '');
            }
        }
    });

    it('saves a build in one job each, after its tests and only under its own key', () => {
        const saves = Object.keys(workflow.jobs).flatMap(id => workflow.steps(id)
            .filter(step => /engine-node\.node|engine_wasm_session\.wasm/.test(String(step.with?.path))).map(step => [id, step.name, step.if, step.with!.key]));
        expect(saves).toEqual([
            ['core', 'Save the Rust core add-on', "steps.due.outputs.due != 'false' && steps.ready.outputs.same == 'true'", '${{ steps.rust-core.outputs.addon-key }}'],
            // of the two shards one saves
            ['ui-shards', 'Save the Rust core module', "steps.due.outputs.due != 'false' && matrix.shard == 2 && steps.ready.outputs.same == 'true'", '${{ steps.rust-core.outputs.wasm-key }}'],
        ]);
        expect(action.outputs['addon-key'].value).toBe('${{ steps.keys.outputs.addon }}');
        expect(action.outputs['wasm-key'].value).toBe('${{ steps.keys.outputs.wasm }}');
        // a step without a status function in its `if` does not run after a failed step
        for (const [id, tests, save] of [['core', 'Tests', 'Save the Rust core add-on'], ['ui-shards', 'Unit tests', 'Save the Rust core module']]) {
            const names = workflow.steps(id).map(step => step.name);
            expect(names.indexOf(tests)).toBeGreaterThan(-1);
            expect(names.indexOf(save)).toBeGreaterThan(names.indexOf(tests));
        }
    });

    it('runs every part of the build script of the UI, which a release runs whole', () => {
        const { scripts } = JSON.parse(read('clock-generator-ui/package.json')) as { scripts: Record<string, string> };
        // a release has no caches of these jobs: after its `npm ci`, one command compiles, type-checks and bundles everything
        expect(scripts.build).toBe('npm run build -w clock-generator && npm run build:core && npm run typecheck && vite build');
        expect(read('.github/scripts/rust-core.sh')).toContain('wasm) cd "$ROOT/clock-generator-ui" && npm run build:core ;;');
        for (const id of ['ui-shards', 'browser-shards']) {
            expect.soft(workflow.step(id, 'Install'), id).toMatchObject({ run: 'npm ci', 'working-directory': '.' });
            expect.soft(workflow.step(id, 'Build the engine'), id).toMatchObject({ run: 'npm run build', 'working-directory': 'clock-generator' });
        }
        for (const id of wasm_jobs) {
            expect.soft(workflow.steps(id).some(step => step.run === 'npm run build:core'), id).toBe(false);
        }
        // the type check, lint and icon check run once for the commit in Code checks; knip stays in UI build because vite.config.ts reads the WASM module; UI browser bundles it
        expect(workflow.step('unit-checks', 'Code checks').run).toBe('npm run checks');
        const { scripts: engine_scripts } = JSON.parse(read('clock-generator/package.json')) as { scripts: Record<string, string> };
        expect(engine_scripts.checks).toBe('node scripts/ci/code-checks.js');
        const checks = read('clock-generator/scripts/ci/code-checks.js');
        for (const [cwd, ...names] of [
            // the lint of Code checks is the types run: the one that finds the faults that need types
            ['engine', 'knip', 'knip:prod', 'test:typecheck', 'build', 'lint:types'],
            ['page', 'lint:types', 'check:icons', 'typecheck'],
        ]) {
            for (const name of names) expect.soft(checks, `${cwd} ${name}`).toContain(`command: ['npm', 'run', '${name}'], cwd: ${cwd}`);
        }
        expect(checks).not.toContain("'knip'], cwd: page");
        expect(workflow.step('ui-shards', 'Unused files, exports and dependencies')).toMatchObject({ if: "steps.due.outputs.due != 'false' && matrix.shard == 1", run: 'npm run knip' });
        const ui_step_names = workflow.steps('ui-shards').map(step => step.name);
        expect(ui_step_names.indexOf('Unused files, exports and dependencies')).toBeGreaterThan(ui_step_names.indexOf('Rust core is ready'));
        expect(workflow.step('browser-shards', 'Build the UI').run).toBe('npx --no-install vite build');
        expect(workflow.steps('ui-shards').some(step => step.name === 'Build the UI')).toBe(false);
        expect(read('.github/workflows/release.yml').match(/npm run build$/gm)).toHaveLength(2);
        // Code checks and UI browser run under the same conditions as UI build on PR, master push and release
        for (const context of [pr, push, release]) {
            for (const id of ['unit-checks', 'browser-shards', 'ui-shards']) expect.soft(jobRuns(id, context), id).toBe(true);
        }
    });

    it('installs packages once in a job, and only when the cache has none for these package files', () => {
        const page = ['unit-checks', 'ui-shards', 'ui-samples-shards', 'browser-shards'];
        for (const [kind, ids] of Object.entries({ all: page, engine: ['unit-shards', 'docs', 'generation-shards', 'record-shards', 'record-after-merge'] })) {
            for (const id of ids) {
                const steps = workflow.steps(id);
                const installs = steps.filter(step => /\bnpm (?:ci|install)\b/.test(step.run ?? ''));
                expect(installs, id).toHaveLength(1);
                expect.soft(installs[0].if, id).toMatch(/(^| && )steps\.modules\.outputs\.cache-hit != 'true'$/);
                // the page needs the packages of both folders; `npm ci` in the engine's folder, where its jobs run, installs only the engine's
                expect.soft(installs[0]['working-directory'], id).toBe(kind === 'all' ? '.' : undefined);
                const restore = steps.find(step => step.id === 'modules')!;
                expect.soft(restore.with, id).toEqual({
                    path: `node_modules\nclock-generator/node_modules\n${kind === 'all' ? 'clock-generator-ui/node_modules\n' : ''}`,
                    key: `node-modules-${kind}-\${{ runner.os }}-\${{ runner.arch }}-node26-\${{ hashFiles('package.json', 'package-lock.json', 'clock-generator/package.json', 'clock-generator-ui/package.json') }}`,
                });
                expect.soft(workflow.step(id, 'Save node_modules').with, id).toEqual(restore.with);
            }
        }
    });

    it('has one lock file, and nothing that makes setup-node cache packages in a job with secrets', () => {
        const root = JSON.parse(read('package.json')) as Record<string, unknown>;
        expect(root.workspaces).toEqual(['clock-generator', 'clock-generator-ui']);
        // with either field naming npm, setup-node 7 keeps a cache without being asked, also in the jobs that deploy the site
        for (const field of ['packageManager', 'devEngines']) expect.soft(root, field).not.toHaveProperty(field);
        // a version here would be one more to raise for a release
        expect(root).not.toHaveProperty('version');
        for (const folder of ['clock-generator', 'clock-generator-ui']) expect.soft(existsSync(path.join(repository, folder, 'package-lock.json')), folder).toBe(false);
    });

    it('saves each cargo folder in one job, with the paths and the key it is restored with', () => {
        for (const [name, id, save, prefix, folder] of [
            ['Cargo folder of the add-on', 'core', 'Save the cargo folder of the add-on', 'cargo-addon-v2-', 'clock-generator-core/target/addon'],
            ['Cargo folder of the module', 'ui-shards', 'Save the cargo folder of the module', 'cargo-wasm-', 'clock-generator-core/target'],
        ]) {
            const restore = actionStep(name);
            const saved = workflow.step(id, save);
            // the paths are part of the identity of a cache entry
            expect.soft(saved.with!.path, name).toBe(restore.with!.path);
            expect.soft(String(restore.with!.path).trim().split('\n').at(-1), name).toBe(folder);
            // both name the way of compiling, so that neither an exact nor a similar key finds a folder of the other
            expect.soft(restore.with!.key.startsWith(`${prefix}\${{ env.SIMULATOR_BUILD }}-\${{ runner.os }}-`), name).toBe(true);
            expect.soft(restore.with!['restore-keys'], name).toBe(`${prefix}\${{ env.SIMULATOR_BUILD }}-\${{ runner.os }}-`);
            const output = `${restore.id}-key`;
            expect.soft(saved.with!.key, name).toBe(`\${{ steps.rust-core.outputs.${output} }}`);
            if (id === 'ui-shards') expect.soft(saved.if, name).toContain(' && matrix.shard == 2 && ');
            expect.soft(saved.if, name).toContain(`steps.rust-core.outputs.${output} != ''`);
            const key = (hit: string, primary: string) => render(action.outputs[output].value, {
                [`steps.${restore.id}.outputs.cache-hit`]: hit, [`steps.${restore.id}.outputs.cache-primary-key`]: primary,
            });
            expect.soft(key('true', 'k'), name).toBe('');
            expect.soft(key('false', 'k'), name).toBe('k');
            expect.soft(key('', ''), name).toBe('');
        }
        // the folder of the tests holds all of target/, so the add-on leaves it before the job ends, after its own saves
        const names = workflow.steps('core').map(step => step.name);
        const taken_out = names.indexOf('Take the add-on out of the folder of the tests');
        expect(taken_out).toBeGreaterThan(names.indexOf('Save the Rust core add-on'));
        expect(taken_out).toBeGreaterThan(names.indexOf('Save the cargo folder of the add-on'));
        // and it is restored before the compile starts to read cargo's registry
        expect(names.indexOf('Cargo registry and target folder')).toBeLessThan(names.indexOf('Rust core'));
        expect(workflow.step('core', 'Cargo registry and target folder').with!.key).toMatch(/^cargo-test-/);
    });

    it('starts to compile before the engine and the packages, so that they run beside it', () => {
        for (const id of Object.keys(loads).filter(job => job !== 'core')) {
            const names = workflow.steps(id).map(step => step.name ?? '');
            const setup = names.map((name, index) => /^(Restore node_modules|Install|Build$|Build the engine)/.test(name) ? index : -1).filter(index => index >= 0);
            expect.soft(setup.length, id).toBeGreaterThan(2);
            expect.soft(Math.min(...setup), id).toBeGreaterThan(names.indexOf('Rust core'));
            expect.soft(Math.max(...setup), id).toBeLessThan(names.indexOf('Rust core is ready'));
        }
        expect(workflow.step('record-shards', 'Generate the jobs of the shard').run).toContain(' --no-build ');
    });

    it('installs the version of rust-toolchain.toml, which .tool-versions gives asdf too', () => {
        expect(read('clock-generator-core/rust-toolchain.toml')).toContain(`channel = "${workflow.env.RUST_VERSION}"`);
        expect(read('.tool-versions').split('\n')).toContain(`rust ${workflow.env.RUST_VERSION}`);
    });
});
