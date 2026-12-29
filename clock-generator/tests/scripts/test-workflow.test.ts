import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { assignsTestsRequired, folderOf, readWorkflow, setsTestsRequired, vitestOptions, type Job, type Step } from '../ci/workflow';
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
        // GitHub compares a number and a text by their value, so the contexts here hold numbers as text
        if (/^\d+$/.test(term)) return term;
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
const summary_steps: Record<string, string> = {
    unit: 'Result of the unit tests', generation: 'Result of the generation tests', record: 'Result of the shards',
    ui: 'Result of the unit tests of the page', 'ui-samples': 'Result of the sample tests of the page', browser: 'Result of the browser checks',
};
/** Runs the script of a summary job with the results of the jobs it follows, and works out how the job ends after it */
function runSummary(id: string, results: Record<string, string>, job = workflow.jobs[id]) {
    const step = job.steps!.find(it => it.name === summary_steps[id])!;
    const context = { ...pr, ...stepContext('true', 1), ...Object.fromEntries(Object.entries(results).map(([name, result]) => [`needs.${name}.result`, result])) };
    const env = Object.fromEntries(Object.entries(step.env!).map(([key, value]) => [key, render(value, context)]));
    const { status, stdout } = spawnSync('bash', ['-c', step.run!], { encoding: 'utf8', env: { ...env, PATH: process.env.PATH, GITHUB_STEP_SUMMARY: '/dev/null' } });
    // GitHub shows a skipped job as passed where its name is a required check
    const runs = holds(job.if, context, Object.values(results).some(result => result !== 'success'));
    return { status, stdout, result: runs ? runJob(job, context, status === 0 ? undefined : label(step)).result : 'skipped' };
}

const label = (step: Step) => step.name ?? step.uses!;
const usage_report = 'Peak memory and processor time';
// the steps that report on a job, also on one that failed
const reports: Record<string, string[]> = { 'generation-shards': ['Generation timing report', usage_report], 'record-shards': ['Job files', usage_report] };
const reportsOf = (id: string) => reports[id] ?? [usage_report];
// the step of each suite that runs its tests
const test_steps: Record<string, string> = {
    'unit-shards': 'Unit tests', 'unit-checks': 'Code checks', core: 'Tests', 'generation-shards': 'Generation tests',
    'record-shards': 'Generate the jobs of the shard', 'ui-shards': 'Unit tests', 'ui-samples-shards': 'Sample tests', 'browser-shards': 'Generate in a browser',
};
// what is done once for all shards, with the shard that does it. Every other step belongs to each shard
const steps_of_one_shard: Record<string, Record<string, number>> = {
    'ui-shards': { 'Unused files, exports and dependencies': 1, 'Save the Rust core module': 2, 'Save the cargo folder of the module': 2 },
};

/** What the steps before give to the conditions of a job: caches that hold nothing, so that every step has something to do, or all of them */
const stepContext = (due: string, shard: number, cached = false): Context => ({
    'steps.due.outputs.due': due,
    'steps.modules.outputs.cache-hit': cached ? 'true' : '',
    'steps.ready.outputs.same': cached ? '' : 'true',
    'steps.rust-core.outputs.cargo-addon-key': cached ? '' : 'key',
    'steps.rust-core.outputs.cargo-wasm-key': cached ? '' : 'key',
    'matrix.shard': String(shard),
});

/** Whether the `if` of a step or a job holds after a failure or without one. Without a status function it has an implicit `success()` */
function holds(expression: string | undefined, context: Context, failed: boolean): boolean {
    const condition = unwrap(expression ?? 'success()');
    const whole = /\b(success|failure|cancelled|always)\(\)/.test(condition) ? condition : `success() && (${condition})`;
    return Boolean(evaluate(whole.replace(/\bsuccess\(\)/g, String(!failed)).replace(/\bfailure\(\)/g, String(failed)), context));
}

/**
 * The steps that GitHub runs in a job when the step `bad` fails, by their labels, and the result that the job hands to its summary. A
 * failure that `continue-on-error` accepts counts as a success.
 */
function runJob(job: Job, context: Context, bad?: string) {
    let failed = false;
    const accepts = (it: Step | Job) => String(it['continue-on-error'] ?? false) !== 'false';
    const ran = job.steps!.filter(step => {
        const runs = holds(step.if, context, failed);
        if (runs && label(step) === bad && !accepts(step)) failed = true;
        return runs;
    }).map(label);
    return { ran, result: failed && !accepts(job) ? 'failure' : 'success' };
}

/** GitHub gives the jobs of a matrix one result together. The order of the bad ones after `failure` makes no difference to a summary */
const matrixResult = (results: string[]) => ['failure', 'cancelled', 'skipped'].find(bad => results.includes(bad)) ?? 'success';

/** Every way in which a failed step leaves the job green, starts another step than the reports, or keeps a report from running */
function hiddenFailures(id: string, job: Job): string[] {
    const found = [1, 2].flatMap(shard => {
        const context = stepContext('true', shard);
        const work = runJob(job, context).ran.filter(step => !reportsOf(id).includes(step));
        return work.flatMap(bad => {
            const { ran, result } = runJob(job, context, bad);
            const after = ran.slice(ran.indexOf(bad) + 1);
            return [
                ...result === 'failure' ? [] : [`${bad} fails, and the job ends with ${result}`],
                ...after.filter(step => !reportsOf(id).includes(step)).map(step => `${step} runs after ${bad} failed`),
                ...reportsOf(id).filter(step => !after.includes(step)).map(step => `${step} does not run after ${bad} failed`),
            ];
        });
    });
    return [...new Set(found)];
}

// GitHub's shell has no `pipefail` and gives the exit code of the last command
const second_command = /[|;&\n]/;

const part = '${{ matrix.shard }}/${{ strategy.job-total }}';
// how the command of each suite starts, before the options of Vitest
const suite_starts: Record<string, string> = {
    'unit-shards': 'npx --no-install vitest run', 'generation-shards': 'npx --no-install vitest run',
    'ui-shards': 'npm run test:fast --', 'ui-samples-shards': 'npm run test:samples --',
};
// the sharded steps that do not run Vitest directly, with the words that give them their part
const other_parts: Record<string, string> = { 'record-shards': `--shard ${part}`, 'browser-shards': `npm run test:browser -- --part ${part}` };

/** Fails unless a shard takes its own part of the tests. The command of a suite may hold nothing else that chooses among them */
function expectOwnPart(id: string, { run }: Step) {
    const start = suite_starts[id];
    if (start) expect(vitestOptions(run!, start).shard).toBe('<matrix.shard>/<strategy.job-total>');
    else expect(` ${run!.replace(/[ \t]+/g, ' ')} `).toContain(` ${other_parts[id]} `);
}

/** Every step that a shard leaves out although its job is due. Full caches leave out more, but never the tests */
function lostSteps(id: string, job: Job): string[] {
    const found = [1, 2].flatMap(shard => ['true', '', 'unknown'].flatMap(answer => [false, true].flatMap(cached => {
        const { ran } = runJob(job, stepContext(answer, shard, cached));
        const expected = cached ? [test_steps[id]] : job.steps!.map(label).filter(step => (steps_of_one_shard[id]?.[step] ?? shard) === shard);
        const others = Object.entries(steps_of_one_shard[id] ?? {}).filter(([, only]) => only !== shard).map(([step]) => step);
        return [
            ...expected.filter(step => !ran.includes(step)).map(step => `${step} does not run in shard ${shard}`),
            ...others.filter(step => ran.includes(step)).map(step => `${step} runs in shard ${shard} too`),
        ];
    })));
    return [...new Set(found)];
}

/** Every way in which the files that the tests of a suite write do not come to its upload, or not from each shard */
function lostReports(id: string, job: Job): string[] {
    const [tests, upload] = [test_steps[id], reportsOf(id)[0]].map(name => job.steps!.find(step => step.name === name)!);
    if (!upload.uses?.startsWith('actions/upload-artifact@')) return [`${label(upload)} is no upload`];
    // the generation tests name two files, from the folder they run in; the record names the folder of its job files
    const written = id === 'generation-shards'
        ? [vitestOptions(tests.run!)['outputFile.json']!, vitestOptions(tests.run!)['outputFile.junit']!]
        : [`${/ run \.\. "([^"]+)" /.exec(tests.run!)![1].replace('$RUNNER_TEMP', '/temp')}/job.json`];
    // the folder of a step holds for commands only: an upload reads its paths from the root
    const taken = render(String(upload.with!.path), { 'runner.temp': '/temp' }).trim().split('\n').map(file => path.posix.resolve('/repository', file));
    const names = [1, 2].map(shard => render(String(upload.with!.name), { 'matrix.shard': String(shard) }));
    return [
        ...written.map(file => path.posix.resolve('/repository', folderOf(job, tests), file))
            .filter(file => !taken.some(pattern => path.posix.matchesGlob(file, pattern))).map(file => `${label(upload)} does not take ${file}`),
        ...names[0] === names[1] ? [`${label(upload)} has one name for both shards`] : [],
        ...[1, 2].filter(shard => !runJob(job, stepContext('true', shard), label(tests)).ran.includes(label(upload)))
            .map(shard => `${label(upload)} does not run after failed tests in shard ${shard}`),
    ];
}

const packages = Object.fromEntries(['clock-generator', 'clock-generator-ui'].map(folder => [folder, JSON.parse(read(`${folder}/package.json`)) as { scripts: Record<string, string> }]));

/** The runs of Vitest that a command starts, each as its arguments: by itself or through the npm scripts of the package in `folder` */
function vitestRuns(command: string, folder: string): string[][] {
    const wordsOf = (part: string) => (part.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map(word => word.replace(/["']/g, ''));
    return command.replace(/\$\{\{.*?\}\}/g, '<expression>').replace(/\\\n/g, ' ').split(/&&|\|\||[;|&\n]/).flatMap(part => {
        const words = wordsOf(part);
        const vitest = words.findIndex(word => /(^|\/)vitest(\.mjs)?$/.test(word));
        if (vitest !== -1) return words[vitest + 1] === 'list' ? [] : [words.slice(vitest + 1)];
        const npm = words.indexOf('npm');
        if (npm === -1) return [];
        const end = words.includes('--') ? words.indexOf('--') : words.length;
        const own = words.slice(npm + 1, end);
        const flag = own.findIndex(word => /^(-w|--workspace)$/.test(word));
        const workspace = flag === -1 ? folder : own.splice(flag, 2)[1];
        const name = /^(run|run-script)$/.test(own[0]) ? own[1] : /^(test|t)$/.test(own[0]) ? 'test' : undefined;
        if (!name) return [];
        const script = packages[workspace]?.scripts[name];
        if (!script) throw new Error(`No script ${name} in ${workspace}`);
        // npm gives the arguments to the last command of the script
        return vitestRuns([script, ...words.slice(end + 1)].join(' '), workspace);
    });
}

// the steps that run a whole suite, so that a test that nobody runs is a failure (clock-generator/ci/shards.cjs)
const suite_steps = ['unit-shards / Unit tests', 'generation-shards / Generation tests', 'ui-shards / Unit tests', 'ui-samples-shards / Sample tests'];
// the one run of Vitest that takes the tests of a folder out of the unit tests, which run whole beside it
const docs_step = 'docs / Bold labels of the user topics';

/** Every way in which the variable that makes tests required is not on exactly the steps that run a suite, each on the step itself */
function wrongRequirements({ jobs, ...rest }: { jobs: Record<string, Job> }): string[] {
    return [
        ...setsTestsRequired(rest) ? ['the workflow sets it'] : [],
        ...Object.entries(jobs).flatMap(([id, { steps = [], ...job }]) => [
            ...setsTestsRequired(job) ? [`the job ${id} sets it`] : [],
            ...steps.flatMap(step => {
                const name = `${id} / ${label(step)}`;
                const { TESTS_REQUIRED: value, ...env } = step.env ?? {};
                const suite = name !== docs_step && vitestRuns(step.run ?? '', folderOf(jobs[id], step)).length > 0;
                return [
                    ...suite && value !== '1' ? [`${name} runs a suite and sets ${value}`] : [],
                    ...!suite && value !== undefined ? [`${name} runs no suite and sets it`] : [],
                    ...setsTestsRequired({ ...step, env }) ? [`${name} sets it elsewhere`] : [],
                ];
            }),
        ]),
    ];
}

// what else could set the variable for those steps: the other workflows, the actions, the scripts, and the npm scripts that two of them run through
const other_files = [
    ...['.github/workflows', '.github/actions', '.github/scripts'].flatMap(folder => readdirSync(path.join(repository, folder), { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile()).map(entry => path.relative(repository, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))),
    'clock-generator/package.json', 'clock-generator-ui/package.json',
].filter(file => file !== '.github/workflows/test.yml');

/** Whether a file of these sets the variable. A file of another kind than YAML and package.json is read as shell text */
function fileSetsIt(file: string, text: string): boolean {
    if (/\.ya?ml$/.test(file)) return setsTestsRequired(parse(text));
    if (!file.endsWith('/package.json')) return assignsTestsRequired(text);
    return Object.values((JSON.parse(text) as { scripts: Record<string, string> }).scripts).some(assignsTestsRequired);
}

describe('the runs that must execute tests', () => {
    it('are the four suites of test.yml, each by a variable of its own step', () => {
        const running = Object.entries(workflow.jobs).flatMap(([id, job]) => job.steps!
            .filter(step => vitestRuns(step.run ?? '', folderOf(job, step)).length > 0).map(step => `${id} / ${label(step)}`));
        expect(running.sort()).toEqual([...suite_steps, docs_step].sort());
        expect(wrongRequirements(workflow)).toEqual([]);
        // it filters by folder: what else those projects have is not missing there
        expect(vitestRuns(workflow.step('docs', 'Bold labels of the user topics').run!, 'clock-generator'))
            .toEqual([['run', '--project', 'unit', '--project', 'unit-shared', 'tests/docs', '--reporter=default']]);
        for (const kind of [/^\.github\/workflows\//, /^\.github\/actions\//, /^\.github\/scripts\/.+\.sh$/]) expect(other_files.some(file => kind.test(file)), String(kind)).toBe(true);
        expect(other_files.filter(file => fileSetsIt(file, read(file)))).toEqual([]);
    });

    const change = (name: string, edit: (step: Step, job: Job, whole: { env: Record<string, string> }) => void) => {
        const [id, step_name] = name.split(' / ');
        const changed = structuredClone({ env: workflow.env, jobs: workflow.jobs });
        edit(changed.jobs[id].steps!.find(step => step.name === step_name)!, changed.jobs[id], changed);
        return wrongRequirements(changed);
    };

    it.each(suite_steps)('finds the variable missing, off, on the job or on the workflow of %s', name => {
        expect(change(name, step => { delete step.env!.TESTS_REQUIRED; })).toEqual([`${name} runs a suite and sets undefined`]);
        expect(change(name, step => { step.env!.TESTS_REQUIRED = '0'; })).toEqual([`${name} runs a suite and sets 0`]);
        expect(change(name, (step, job) => { delete step.env!.TESTS_REQUIRED; job.env = { TESTS_REQUIRED: '1' }; }))
            .toEqual([`the job ${name.split(' / ')[0]} sets it`, `${name} runs a suite and sets undefined`]);
        expect(change(name, (step, _, whole) => { delete step.env!.TESTS_REQUIRED; whole.env.TESTS_REQUIRED = '1'; }))
            .toEqual(['the workflow sets it', `${name} runs a suite and sets undefined`]);
    });

    it.each([
        ['npx --no-install vitest run --project unit', 'clock-generator'], ['npm test', 'clock-generator-ui'], ['npm run test:generation -- --shard=1/2', 'clock-generator'],
        ['npm ci && npm run -w clock-generator-ui test:fast', '.'], ['set -eu\nCI=1 node_modules/.bin/vitest run', '.'],
    ])('finds a new step with %j that does not set it', (run, folder) => {
        const step = { name: 'New', run, 'working-directory': folder };
        expect(change('core / Tests', (_, job) => { job.steps!.push(step); })).toEqual(['core / New runs a suite and sets undefined']);
    });

    it('finds the variable on a step that runs no suite, on the docs checks and in a command', () => {
        for (const name of ['unit-shards / Build', docs_step]) expect(change(name, step => { step.env = { TESTS_REQUIRED: '1' }; })).toEqual([`${name} runs no suite and sets it`]);
        expect(change('unit-shards / Unit tests', step => { step.run = `TESTS_REQUIRED=0 ${step.run}`; })).toEqual(['unit-shards / Unit tests sets it elsewhere']);
        expect(change('unit-shards / Build', step => { step.run = `echo "TESTS_REQUIRED=0" >> "$GITHUB_ENV"\n${step.run}`; })).toEqual(['unit-shards / Build sets it elsewhere']);
    });

    it('finds the variable on a container and in the shell of a job', () => {
        for (const more of [{ container: { image: 'node', env: { TESTS_REQUIRED: '0' } } }, { defaults: { run: { shell: 'env TESTS_REQUIRED=0 bash {0}' } } }]) {
            expect(change('core / Tests', (_, job) => { Object.assign(job, more); })).toEqual(['the job core sets it']);
        }
    });

    it('takes comments, messages and names in test.yml that only mention the variable', () => {
        const text = [
            '# TESTS_REQUIRED=0 would let a shard without tests pass',
            'on: push',
            'jobs:',
            '  unit:',
            '    runs-on: ubuntu-latest',
            '    steps:',
            '      - name: Runner, without TESTS_REQUIRED',
            '        run: |',
            '          # the step with TESTS_REQUIRED is the next one',
            '          echo "TESTS_REQUIRED decides this"',
            '      - run: npx vitest run',
            '        env:',
            "          TESTS_REQUIRED: '1'",
        ].join('\n');
        expect(wrongRequirements(readWorkflow(text))).toEqual([]);
    });

    it.each([
        ['TESTS_REQUIRED=0 npx vitest run'], ['npm ci && TESTS_REQUIRED= npm test'], ['CI=1 TESTS_REQUIRED="0" npm test'], ['export TESTS_REQUIRED=0'], ['export CI TESTS_REQUIRED'],
        ['env CI=1 TESTS_REQUIRED=0 npm test'], ['env -u TESTS_REQUIRED npm test'], ['env \'TESTS_REQUIRED=0\' npm test'], ['cross-env TESTS_REQUIRED=0 vitest run'],
        ['unset TESTS_REQUIRED'], ['unset \\\n  TESTS_REQUIRED'], [': "${TESTS_REQUIRED:=0}"'],
        ['echo "TESTS_REQUIRED=0" >> "$GITHUB_ENV"'], ['echo TESTS_REQUIRED=0 >> $GITHUB_ENV'], ["echo 'TESTS_REQUIRED=0' | tee -a ${GITHUB_ENV}"],
        ['{ echo "CI=1"; echo "TESTS_REQUIRED=0"; } >> "$GITHUB_ENV"'], ['echo "TESTS_REQUIRED<<END" >> "$GITHUB_ENV"'],
        ["printf 'CI=1\\nTESTS_REQUIRED=0\\n' >> \"$GITHUB_ENV\""], ["printf '%s=%s\\n' TESTS_REQUIRED 0 >> \"$GITHUB_ENV\""],
        ['cat >> "$GITHUB_ENV" <<END\nTESTS_REQUIRED=0\nEND'], ["cat <<'END' >> $GITHUB_ENV\nCI=1\nTESTS_REQUIRED=0\nEND"],
        // a comment or a message does not hide what comes before or after it
        ['echo "a # b"; export TESTS_REQUIRED=0'], ["echo 'it # is' && unset TESTS_REQUIRED"], ['echo "$(echo " # ")"; export TESTS_REQUIRED=0'], ['# why \\\nexport TESTS_REQUIRED=0'],
        ['export TESTS_REQUIRED=0 # why'], ['echo "TESTS_REQUIRED decides this"; unset TESTS_REQUIRED'], ['echo "TESTS_REQUIRED" | xargs unset'],
    ])('finds the assignment in %j', text => {
        expect(assignsTestsRequired(text)).toBe(true);
    });

    it.each([
        ['# TESTS_REQUIRED=0 would let it pass'], ['npm ci # GitHub\'s step sets "TESTS_REQUIRED"'], ['cat "$(ls "$DIR")" # not TESTS_REQUIRED'], ['if true; then\n  # TESTS_REQUIRED\n  npm ci\nfi'],
        ['echo "TESTS_REQUIRED decides this"'], ['echo TESTS_REQUIRED decides this >&2'], ['[ -d dist ] || { echo "::error::see TESTS_REQUIRED" | tee -a "$GITHUB_STEP_SUMMARY"; exit 1; }'],
        ['[ "$TESTS_REQUIRED" = 1 ] && echo "$TESTS_REQUIRED"'], ['if [ -n "${TESTS_REQUIRED:-}" ]; then npm test; fi'], ['echo "required=$TESTS_REQUIRED" >> "$GITHUB_ENV"'],
        ['echo "${{ env.TESTS_REQUIRED }}"'], ['MY_TESTS_REQUIRED=0 TESTS_REQUIRED_BY=me npm test'], ['echo "tree=$TREE" >> "$GITHUB_ENV"'],
    ])('finds none in %j', text => {
        expect(assignsTestsRequired(text)).toBe(false);
    });

    // small files of their own, because a real one may write the same settings in another way
    const other_yml = '.github/workflows/other.yml';
    const action_yml = '.github/actions/other/action.yml';
    const script_sh = '.github/scripts/other.sh';
    const workflow_start = 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n';
    const action_start = 'name: Other\ndescription: An example\nruns:\n  using: composite\n  steps:\n';

    it.each([
        ['another workflow', other_yml, `env:\n  TESTS_REQUIRED: '0'\n${workflow_start}      - run: npm ci\n`],
        ['a run block of another workflow', other_yml, `${workflow_start}      - run: |\n          export TESTS_REQUIRED=0\n`],
        ['an action', action_yml, `${action_start}    - run: npm ci\n      shell: bash\n      env:\n        TESTS_REQUIRED: '0'\n`],
        ['a run block of an action', action_yml, `${action_start}    - shell: bash\n      run: |\n        echo "TESTS_REQUIRED=0" >> "$GITHUB_ENV"\n`],
        ['a script', script_sh, 'echo "TESTS_REQUIRED=0" >> "$GITHUB_ENV"\n'],
        ['an npm script of the engine', 'clock-generator/package.json', '{ "scripts": { "test:all": "npm run compile && TESTS_REQUIRED=0 vitest run" } }'],
        ['an npm script of the page', 'clock-generator-ui/package.json', '{ "scripts": { "test:samples": "TESTS_REQUIRED=0 vitest run samples" } }'],
    ])('finds the variable in %s', (_, file, text) => {
        expect(fileSetsIt(file, text)).toBe(true);
    });

    it.each([
        ['a comment of another workflow', other_yml, `# the steps of test.yml set TESTS_REQUIRED: 1\n${workflow_start}      - run: npm ci\n`],
        ['a comment in a run block', other_yml, `${workflow_start}      - run: |\n          # test.yml sets TESTS_REQUIRED=1\n`],
        ['the name of a step', action_yml, `${action_start}    - name: Install, whatever TESTS_REQUIRED is\n      run: npm ci\n      shell: bash\n`],
        ['a comment of a script', script_sh, "# the job's steps set TESTS_REQUIRED=1\n"],
        ['a message of a script', script_sh, 'echo "TESTS_REQUIRED decides this"\n'],
    ])('takes %s that only names the variable', (_, file, text) => {
        expect(fileSetsIt(file, text)).toBe(false);
    });
});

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
                const due = id.startsWith('generation') ? runs_generation : id.startsWith('record') ? runs_record : true;
                expect.soft(jobRuns(id, context), `${id} ${JSON.stringify(context)}`).toBe(due);
            }
        }
    });

    it('draft-same-jobs', () => {
        // No job or step reads the draft state, and marking a draft ready does not start a second run.
        expect(JSON.stringify(workflow.jobs)).not.toMatch(/draft/i);
        expect(workflow.on).toMatchObject({ pull_request: { types: ['opened', 'synchronize', 'reopened'] } });

        for (const id of Object.keys(workflow.jobs)) {
            expect.soft(jobRuns(id, pr), id).toBe(true);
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

    it('ends each suite after its first steps when only documentation changed, and lets no shard leave out a step for any other answer', () => {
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
            const labels = steps.map(label);
            for (const shard of [1, 2]) for (const cached of [false, true]) {
                const skipped = runJob(workflow.jobs[id], stepContext('false', shard, cached));
                const usage = labels.filter(step => step === usage_report);
                expect.soft(skipped, id).toEqual({ ran: [...labels.slice(0, due + 1), ...usage], result: 'success' });
            }
        }
        for (const id of suites) expect.soft(lostSteps(id, workflow.jobs[id]), id).toEqual([]);
        for (const answer of ['true', '', 'unknown']) {
            const { ran } = runJob(workflow.jobs.record, stepContext(answer, 1));
            // it needs the answer of the script, so that it does not run after a checkout that failed. The script writes one or fails its job
            const left_out = answer === 'true' ? [] : ['Never worse'];
            expect.soft(workflow.steps('record').map(label).filter(step => !ran.includes(step)), `record: ${answer}`).toEqual(left_out);
        }
    });

    it.each<[string, string, (step: (name: string) => Step) => void, string]>([
        ['tests in one shard only', 'unit-shards', step => { step('Unit tests').if += ' && matrix.shard == 1'; }, 'Unit tests does not run in shard 2'],
        ['another step in one shard only', 'browser-shards', step => { step('Build the UI').if += ' && matrix.shard == 2'; }, 'Build the UI does not run in shard 1'],
        ['tests that full caches skip', 'generation-shards', step => { step('Generation tests').if += " && steps.modules.outputs.cache-hit != 'true'"; }, 'Generation tests does not run in shard 1'],
        ['a save in both shards', 'ui-shards', step => { step('Save the Rust core module').if = step('Unit tests').if; }, 'Save the Rust core module runs in shard 1 too'],
    ])('finds %s', (_, id, change, problem) => {
        const job = structuredClone(workflow.jobs[id]);
        change(name => job.steps!.find(step => step.name === name)!);
        expect(lostSteps(id, job)).toContain(problem);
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
        for (const [id, jobs] of Object.entries(summaries)) {
            expect(needs(id)).toEqual(jobs);
            // the condition holds when a job before it failed, was cancelled or was skipped: GitHub adds no success() to it
            expect(workflow.jobs[id].if).toContain('!cancelled()');
            expect(workflow.steps(id)[0].name).toBe(summary_steps[id]);
            const run = (results: string[]) => runSummary(id, Object.fromEntries(jobs.map((job, index) => [job, results[index]])));
            const good = run(jobs.map(() => 'success'));
            expect(good, id).toMatchObject({ status: 0, result: 'success' });
            // a suite that was not due ends with success too, so the text must not claim that its tests ran
            if (id !== 'record') expect.soft(good.stdout, id).toMatch(/ passed.*, or were not due\.\n$/);
            for (const bad of jobs) for (const result of ['failure', 'cancelled', 'skipped', '']) {
                const done = run(jobs.map(job => job === bad ? result : 'success'));
                expect.soft(done, `${id}: ${bad} ${result}`).toMatchObject({ status: 1, result: 'failure' });
                expect.soft(done.stdout, `${id}: ${bad} ${result}`).toContain('::error::');
            }
        }
    });

    it('ends a suite as failed when any of its steps fails, runs only the reports after it, and fails the summary', () => {
        for (const id of suites) {
            expect.soft(hiddenFailures(id, workflow.jobs[id]), id).toEqual([]);
            for (const step of workflow.steps(id)) {
                expect.soft(step.run ?? '', `${id} / ${label(step)}`).not.toMatch(second_command);
                expect.soft(step, `${id} / ${label(step)}`).not.toHaveProperty('shell');
            }
        }
        for (const [id, jobs] of Object.entries(summaries)) for (const job of jobs) {
            const context = stepContext('true', 1);
            const { result } = runJob(workflow.jobs[job], context, test_steps[job]);
            expect.soft(runSummary(id, { ...Object.fromEntries(jobs.map(name => [name, 'success'])), [job]: result }).result, `${id}: ${job}`).toBe('failure');
        }
        // two jobs are a check themselves and run steps of their own
        for (const id of ['record', 'docs']) for (const bad of workflow.steps(id).map(label)) {
            const context = { ...prod_pr, 'env.SIMULATOR_BUILD': 'shipping', ...stepContext('true', 1) };
            expect.soft(runJob(workflow.jobs[id], context, bad).result, `${id} / ${bad}`).toBe('failure');
        }
    });

    it.each<[string, (job: Job, step: (name: string) => Step) => void, string]>([
        ['a build whose failure is accepted', (_, step) => { step('Build')['continue-on-error'] = true; }, 'Build fails, and the job ends with success'],
        ['tests whose failure is accepted', (_, step) => { step('Unit tests')['continue-on-error'] = true; }, 'Unit tests fails, and the job ends with success'],
        ['a job whose failure is accepted', job => { job['continue-on-error'] = true; }, 'Unit tests fails, and the job ends with success'],
        ['tests that always run', (_, step) => { step('Unit tests').if = "always() && steps.due.outputs.due != 'false'"; }, 'Unit tests runs after Build failed'],
        ['a report that a failure skips', (_, step) => { delete step(usage_report).if; }, `${usage_report} does not run after Unit tests failed`],
    ])('finds %s', (_, change, problem) => {
        const job = structuredClone(workflow.jobs['unit-shards']);
        change(job, name => job.steps!.find(step => step.name === name)!);
        expect(hiddenFailures('unit-shards', job)).toContain(problem);
    });

    it('fails a summary when one shard of two failed, was cancelled or was skipped', () => {
        for (const [id, jobs] of Object.entries(summaries)) {
            const run = (shards: string[]) => runSummary(id, Object.fromEntries(jobs.map(job => [job, workflow.jobs[job].strategy ? matrixResult(shards) : 'success'])));
            expect.soft(run(['success', 'success']).result, id).toBe('success');
            for (const shards of [['failure', 'success'], ['success', 'failure'], ['success', 'cancelled'], ['skipped', 'success'], ['cancelled', 'failure']]) {
                expect.soft(run(shards).result, `${id}: ${shards}`).toBe('failure');
            }
        }
    });

    it.each<[string, (job: Job, step: Step) => void, string]>([
        ['a step whose failure is accepted', (_, step) => { step['continue-on-error'] = true; }, 'success'],
        ['a job whose failure is accepted', job => { job['continue-on-error'] = true; }, 'success'],
        ['a step that a failed shard skips', (_, step) => { step.if = "needs.unit-shards.result == 'success'"; }, 'success'],
        ['a job that a failed shard skips', job => { delete job.if; }, 'skipped'],
    ])('does not take a summary for failed that has %s', (_, change, result) => {
        const job = structuredClone(workflow.jobs.unit);
        change(job, job.steps![0]);
        expect(runSummary('unit', { 'unit-shards': 'failure', 'unit-checks': 'success' }, job)).toMatchObject({ status: 1, result });
    });

    it('uploads what the generation tests and the record jobs of each shard write, also after a failure', () => {
        // a default of the whole workflow would change the folder of every command
        expect(workflow).not.toHaveProperty('defaults');
        for (const id of Object.keys(reports)) expect.soft(lostReports(id, workflow.jobs[id]), id).toEqual([]);
    });

    it.each<[string, string, (step: (name: string) => Step) => void, string]>([
        ['tests that run in another folder', 'generation-shards', step => { step('Generation tests')['working-directory'] = '.'; },
            'Generation timing report does not take /repository/.scratch/test-results/generation.json'],
        ['a step of the same name that does not upload', 'generation-shards', step => { step('Generation timing report').uses = 'actions/cache@v6'; }, 'Generation timing report is no upload'],
        ['an upload that a failure skips', 'generation-shards', step => { delete step('Generation timing report').if; }, 'Generation timing report does not run after failed tests in shard 2'],
        ['an upload of one shard', 'record-shards', step => { step('Job files').if += ' && matrix.shard == 1'; }, 'Job files does not run after failed tests in shard 2'],
        ['one name for both shards', 'record-shards', step => { step('Job files').with!.name = 'record-jobs'; }, 'Job files has one name for both shards'],
        ['job files in another folder', 'record-shards', step => { step('Job files').with!.path = 'clock-generator/blast-jobs/*.json'; }, 'Job files does not take /temp/blast-jobs/job.json'],
    ])('finds %s', (_, id, change, problem) => {
        const job = structuredClone(workflow.jobs[id]);
        change(name => job.steps!.find(step => step.name === name)!);
        expect(lostReports(id, job)).toContain(problem);
    });

    it('runs each suite in two shards that take one part of it each, and starts the next run with the durations of the same part', () => {
        const runs: Record<string, string | undefined> = {
            'unit-shards': 'Durations of the last unit tests',
            'generation-shards': 'Durations of the last generation tests',
            'record-shards': undefined,
            'ui-shards': 'Durations of the last unit tests',
            'ui-samples-shards': 'Durations of the last sample tests',
            'browser-shards': undefined,
        };
        const sharded = Object.keys(workflow.jobs).filter(id => workflow.jobs[id].strategy);
        expect(sharded.sort()).toEqual(Object.keys(runs).sort());
        for (const [id, durations] of Object.entries(runs)) {
            // a shard that is cancelled by the failure of the other would hide its own failures
            expect.soft(workflow.jobs[id].strategy, id).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2] } });
            expect.soft(workflow.jobs[id].name, id).toContain(part);
            expect.soft(() => expectOwnPart(id, workflow.step(id, test_steps[id])), id).not.toThrow();
            if (!durations) continue;
            const cache = workflow.step(id, durations).with!;
            expect.soft(cache['restore-keys'], id).toMatch(/-shard-durations-\$\{\{ strategy\.job-total \}\}-\$\{\{ matrix\.shard \}\}-$/);
            expect.soft(cache.key, id).toBe(`${cache['restore-keys']}\${{ github.run_id }}-\${{ github.run_attempt }}`);
        }
        const series = Object.entries(runs).flatMap(([id, durations]) => durations ? [workflow.step(id, durations).with!['restore-keys']] : []);
        expect(new Set(series).size).toBe(series.length);
    });

    describe.each(Object.entries(suite_starts))('the command of %s', (id, start) => {
        const options = start.startsWith('npx') ? '--project unit --reporter=default' : '--reporter=default';
        const command = `${start} --shard=${part} ${options}`;
        // a small workflow of its own, which goes through the same reading as the real one
        const readStep = (run: string) => readWorkflow(JSON.stringify({ jobs: { [id]: { steps: [{ name: test_steps[id], run }] } } })).step(id, test_steps[id]);

        it.each([
            ['one space between the words', command],
            ['a final line break', `${command}\n`],
            ['two spaces between the words', command.replaceAll(' ', '  ')],
            ['a tab between the words', command.replaceAll(' ', '\t')],
            ['no spaces in the braces', command.replaceAll('{{ ', '{{').replaceAll(' }}', '}}')],
        ])('is taken with %s', (_, run) => {
            const step = readStep(run);
            expect(step.run).not.toMatch(second_command);
            expectOwnPart(id, step);
        });

        const other_script = { 'npm run test:fast --': 'npm run test:samples --', 'npm run test:samples --': 'npm run test:fast --' }[start];
        it.each([
            ...['\ntrue', '\n--reporter=json', '; true', ';true', ' && true', '&&true', ' & true', '&true', ' &', ' || true', '||true', ' | tee log', '|tee log', ' src/one.test.ts', ' --passWithNoTests']
                .map(end => command + end),
            ...['--shard=1/2', '--shard=${{ matrix.shard }}/3', '--shard=<matrix.shard>/<strategy.job-total>', ''].map(shard => `${start} ${shard} ${options}`),
            ...other_script ? [command.replace(start, other_script)] : [],
        ])('is refused as %j', run => {
            expect(() => expectOwnPart(id, readStep(run))).toThrow();
        });
    });

    it('reads the spaces inside the braces of an expression as one, and every other character as it is written', () => {
        const { jobs, step, source } = readWorkflow([
            'jobs:',
            '  a:',
            '    name: Unit  ${{matrix.shard}}/${{   strategy.job-total}}',
            '    steps:',
            '      - name: Two  words',
            '        run: |',
            '',
            '          echo "a  b"  ${{matrix.shard}}',
            "          echo ${{  format('}}  {0}',  github.ref)  }}",
            '        with:',
            '          key: a -${{matrix.shard }}- b',
            '          path: |',
            '            one',
            '            two  three',
        ].join('\n') + '\n');
        expect(jobs.a.name).toBe('Unit  ${{ matrix.shard }}/${{ strategy.job-total }}');
        expect(step('a', 'Two  words')).toEqual({
            name: 'Two  words',
            run: 'echo "a  b"  ${{ matrix.shard }}\necho ${{ format(\'}}  {0}\',  github.ref) }}',
            with: { key: 'a -${{ matrix.shard }}- b', path: 'one\ntwo  three\n' },
        });
        // the checks of what a job does not mention read the text of the file
        expect(source('a').body).toContain('${{   strategy.job-total}}');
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
    it('generates every recorded build on a pull request, and lets neither the join nor the check accept one that is missing', () => {
        const record = 'clock-generator/record';
        const groups = readdirSync(path.join(repository, record)).filter(file => file.endsWith('.json')).map(file => (JSON.parse(read(`${record}/${file}`)) as { group: string }).group);
        expect(String(workflow.jobs['record-shards'].env!.BLAST_GROUPS).split(',').sort()).toEqual([...new Set(groups)].sort());
        // the whole commands: an option or a variable that chooses among the builds would show here
        const generate = workflow.step('record-shards', 'Generate the jobs of the shard');
        expect(generate.run).toBe('bash scripts/blast/blast.sh run .. "$RUNNER_TEMP/blast-jobs" --no-store --no-build --shard ${{ matrix.shard }}/${{ strategy.job-total }}');
        const join = workflow.step('record', 'Join the shards');
        expect(join.run!.trim()).toBe('set -o pipefail\npython3 scripts/blast/shard.py merge "$RUNNER_TEMP/blast-jobs" "$RUNNER_TEMP"/shards/record-jobs-* | tee -a "$GITHUB_STEP_SUMMARY"');
        const check = workflow.step('record', 'Check the record');
        expect(check.run).toBe('bash scripts/blast/blast.sh record check --summary "$GITHUB_STEP_SUMMARY" "$RUNNER_TEMP/blast-jobs"');
        for (const step of [generate, join, check]) {
            expect.soft(step, step.name).not.toHaveProperty('continue-on-error');
            expect.soft(step.env, step.name).toBeUndefined();
            expect.soft(step.if, step.name).toBe("steps.due.outputs.due != 'false'");
        }
    });
});

describe('the compiled Rust core in test.yml', () => {
    const loads: Record<string, string> = {
        'unit-shards': 'addon', core: 'addon', 'generation-shards': 'addon', 'record-shards': 'addon',
        'ui-shards': 'wasm', 'browser-shards': 'wasm', 'ui-samples-shards': 'addon wasm',
    };
    const wasm_jobs = Object.keys(loads).filter(id => loads[id].includes('wasm'));
    // the first step of each job that uses the core
    const uses_core: Record<string, string> = {
        'unit-shards': 'Unit tests', core: 'Save the Rust core add-on', 'generation-shards': 'Generation tests',
        'record-shards': 'Generate the jobs of the shard', 'ui-shards': 'Unused files, exports and dependencies', 'browser-shards': 'Build the UI',
        'ui-samples-shards': 'Sample tests',
    };

    it('lets no job wait for another, except the summaries, which hold no machine while they wait', () => {
        // jobs that wait while they run could take all machines, and what they wait for would never start
        expect(Object.keys(workflow.jobs).filter(id => needs(id).length)).toEqual(Object.keys(summaries));
        expect(Object.keys(workflow.jobs).sort()).toEqual([...suites, ...Object.keys(summaries), 'docs'].sort());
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
            expect.soft(ready.if, id).toBe("steps.due.outputs.due != 'false'");
            expect.soft(ready, id).not.toHaveProperty('continue-on-error');
            expect.soft(names.indexOf('Rust core'), id).toBeGreaterThan(-1);
            expect.soft(names.indexOf('Rust core is ready'), id).toBeGreaterThan(names.indexOf('Rust core'));
            expect.soft(names.indexOf(uses_core[id]), id).toBeGreaterThan(names.indexOf('Rust core is ready'));
        }
        const loading = Object.keys(workflow.jobs).filter(id => workflow.steps(id).some(step => step.uses === './.github/actions/rust-core'));
        expect(loading.sort()).toEqual(Object.keys(loads).sort());
        expect(workflow.steps('unit-shards').find(step => step.name === 'Unit tests')!.env).toEqual({ CLOCK_CORE_REQUIRED: '1', TESTS_REQUIRED: '1' });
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
        // the name that tested-tree.sh asks for, which no artifact of a quick run and none of the time before the two ways has
        const upload = workflow.step('docs', 'Upload the tested tree');
        expect(upload.uses).toBe('actions/upload-artifact@v7');
        const name = render(String(upload.with!.name), { 'env.SIMULATOR_BUILD': simulatorBuild(prod_pr), 'env.tree': '$TREE' });
        // tested-tree.test.ts runs the script against this name
        expect(name).toBe('tested-shipping-tree-$TREE');
    });

    it('gives the record jobs no variable that the key of a blast refuses', () => {
        // key.py stops a blast under a CLOCK_* or CORE_* variable it does not know, and only pull requests run these jobs
        const key = (env: Record<string, string>) => spawnSync(python, [path.join(repository, 'clock-generator/scripts/blast/key.py'), '--env'], { encoding: 'utf8', env });
        for (const context of [pr, prod_pr]) {
            // the value of a variable does not matter to the refusal, but the real one of the way of compiling is there
            const env = { ...workflow.env, SIMULATOR_BUILD: simulatorBuild(context) };
            for (const id of ['record-shards', 'record']) {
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
    });

    // what ships is compiled with these
    const expectShippingProfiles = (cargo: string) => {
        const { profile } = parseToml(cargo) as { profile: Record<string, unknown> };
        expect(profile.release).toMatchObject({ lto: true, 'codegen-units': 1 });
        // nothing else, which would change the release settings it takes over
        expect(profile.addon).toEqual({ inherits: 'release', panic: 'unwind' });
    };
    // the same settings in another order and with comments: how the real file is laid out makes no difference
    const other_layout = '[profile.addon] # the add-on\n\npanic = "unwind"\n# why\ninherits="release"\n[profile.release]\ncodegen-units = 1 # one\n\n  lto = true\n';

    it('compiles what ships with the whole program in view, and an add-on that catches a panic', () => {
        expectShippingProfiles(read('clock-generator-core/Cargo.toml'));
        expectShippingProfiles(other_layout);
    });

    it.each([
        ['single quotes', [['"release"', "'release'"], ['"unwind"', "'unwind'"]]],
        ['quoted keys', [['inherits=', '"inherits"='], ['panic =', "'panic' ="], ['lto =', '"lto" ='], ['codegen-units =', '"codegen-units" =']]],
        ['dotted keys', [['[profile.addon]', '[profile]'], ['panic =', 'addon.panic ='], ['inherits=', 'addon.inherits=']]],
    ])('takes the same profiles with %s', (_, changes) => {
        const changed = changes.reduce((text, [from, to]) => {
            expect(text).toContain(from);
            return text.replace(from, to);
        }, other_layout);
        expectShippingProfiles(changed);
    });

    it.each([
        ['lto = true', 'lto = false'],
        ['lto = true', '# lto = true'],
        ['codegen-units = 1', 'codegen-units = 16'],
        ['codegen-units = 1', ''],
        ['inherits="release"', 'inherits="dev"'],
        ['panic = "unwind"', 'panic = "abort"'],
        ['panic = "unwind"', 'panic = "unwind"\nlto = "thin"'],
        ['[profile.release]', '[profile.other]'],
        ['panic = "unwind"', 'panic = "unwind"\n"lto" = "thin"'],
        // the dotted form is valid TOML only where no header opens the profile as well
        ['[profile.addon] # the add-on\n\npanic = "unwind"\n# why\ninherits="release"',
            'profile.addon.inherits = "release"\nprofile.addon.panic = "unwind"\nprofile.addon.lto = "thin"'],
        ['[profile.addon]', 'profile.addon.lto = "thin"\n[profile.addon]'],
        ['lto = true', 'lto = "true"'],
        ['# why', 'this is no TOML'],
    ])('refuses the profiles with %j as %j', (from, to) => {
        const changed = other_layout.replace(from, to);
        expect(changed).not.toBe(other_layout);
        expect(() => expectShippingProfiles(changed)).toThrow();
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
        expect(workflow.step('ui-shards', 'Unused files, exports and dependencies')).toMatchObject({ if: "steps.due.outputs.due != 'false' && matrix.shard == 1", run: 'npm run knip' });
        const ui_step_names = workflow.steps('ui-shards').map(step => step.name);
        expect(ui_step_names.indexOf('Unused files, exports and dependencies')).toBeGreaterThan(ui_step_names.indexOf('Rust core is ready'));
        expect(workflow.step('browser-shards', 'Build the UI').run).toBe('npx --no-install vite build');
        expect(workflow.steps('ui-shards').some(step => step.name === 'Build the UI')).toBe(false);
        // Code checks and UI browser run under the same conditions as UI build on PR, master push and release
        for (const context of [pr, push, release]) {
            for (const id of ['unit-checks', 'browser-shards', 'ui-shards']) expect.soft(jobRuns(id, context), id).toBe(true);
        }
    });

    it('installs packages once in a job, and only when the cache has none for these package files', () => {
        const page = ['unit-checks', 'ui-shards', 'ui-samples-shards', 'browser-shards'];
        for (const [kind, ids] of Object.entries({ all: page, engine: ['unit-shards', 'docs', 'generation-shards', 'record-shards'] })) {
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

    const expectToolchain = (text: string) => {
        expect(parseToml(text)).toHaveProperty('toolchain.channel', workflow.env.RUST_VERSION);
    };

    it('installs the version of rust-toolchain.toml, which .tool-versions gives asdf too', () => {
        expectToolchain(read('clock-generator-core/rust-toolchain.toml'));
        expect(read('.tool-versions').split('\n')).toContain(`rust ${workflow.env.RUST_VERSION}`);
    });

    // an example and not the real file, which may write its channel in any of these ways
    const withChannel = (line: string) => `# the Rust of the core\n[toolchain]\n${line}\nprofile = "minimal"\n`;

    it.each([
        ['in single quotes', `channel = '${workflow.env.RUST_VERSION}'`],
        ['with a quoted key', `"channel" = "${workflow.env.RUST_VERSION}"`],
    ])('takes the same toolchain %s', (_, line) => {
        expectToolchain(withChannel(line));
    });

    it.each([
        ['another version', 'channel = "1.0.0"'],
        ['another version with a quoted key', '"channel" = "1.0.0"'],
        ['a commented channel', `# channel = "${workflow.env.RUST_VERSION}"`],
        ['a second channel, which is no valid TOML', `channel = "1.0.0"\nchannel = "${workflow.env.RUST_VERSION}"`],
    ])('refuses a toolchain with %s', (_, line) => {
        expect(() => expectToolchain(withChannel(line))).toThrow();
    });
});
