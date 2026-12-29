import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestProjectInlineConfiguration } from 'vitest/config';
import type { TestSpecification } from 'vitest/node';
import { runVitest } from './run-vitest';
import { readWorkflow, vitestOptions, type Step } from './workflow';
import DurationSequencer from '../../ci/duration-sequencer';
import { assignShards, estimatedSeconds, secondsOf } from '../../ci/shards.cjs';
import unit_config from '../../vitest.config';

const package_root = path.resolve(__dirname, '../..');
const repo_root = path.resolve(package_root, '..');
const durations_path = path.join(package_root, 'ci/generation-durations.json');
const test_yml_path = path.join(repo_root, '.github/workflows/test.yml');

/**
 * Discovers generation test files independently, matching `vitest.config.ts`:
 * `include: ['src/**\/*.generation.test.ts']`, excluding `dist/*`, `.scratch/**`,
 * `**\/*.game.test.ts`, `node_modules/**`, and `.git/**`.
 */
function discoverGenerationFiles(root: string): string[] {
    const src_dir = path.join(root, 'src');
    const found: string[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.scratch') continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.name.endsWith('.generation.test.ts') && !entry.name.endsWith('.game.test.ts')) {
                found.push(path.relative(root, full).split(path.sep).join('/'));
            }
        }
    };
    walk(src_dir);
    return found.sort();
}

function makeSpec(rel_path: string, project_name = 'generation', root = package_root): TestSpecification {
    return {
        moduleId: path.join(root, rel_path),
        project: { name: project_name },
    } as unknown as TestSpecification;
}

function specKey(spec: TestSpecification, root = package_root): string {
    return `${spec.project.name}:${path.relative(root, spec.moduleId).split(path.sep).join('/')}`;
}

async function runAllShards(specs: TestSpecification[], count: number, root = package_root): Promise<TestSpecification[][]> {
    const result: TestSpecification[][] = [];
    for (let index = 1; index <= count; index++) {
        const sequencer = new DurationSequencer({
            config: {
                root,
                shard: { index, count },
            },
            projects: [],
        } as never);
        result.push(await sequencer.shard(specs));
    }
    return result;
}

describe('the CI shards of the generation tests', () => {
    const items = Object.entries({ a: 146, b: 129, c: 106, d: 103, e: 101, f: 86, g: 77, h: 68, i: 30, j: 20, k: 5 }).map(([key, seconds]) => ({ key, seconds }));

    it('hold every item once, whatever the order the items come in', () => {
        const shards = assignShards(items, 4);
        expect(shards.flat().map(item => item.key).sort()).toEqual(items.map(item => item.key).sort());
        expect(assignShards([...items].reverse(), 4)).toEqual(shards);
    });

    it('keep the two slowest files apart and the loads close', () => {
        const shards = assignShards(items, 4);
        const loads = shards.map(shard => estimatedSeconds(shard));
        expect(shards.find(shard => shard.some(item => item.key === 'a'))!.some(item => item.key === 'b')).toBe(false);
        // the longest file alone sets the estimate of its shard, the rest are dealt out below it
        expect(Math.max(...loads)).toBeLessThanOrEqual(estimatedSeconds([items[0]]) + 40);
    });

    it('count a file with no measured duration as the median', () => {
        expect([...secondsOf(['x', 'y'], { y: 5, z: 1, w: 9 }).entries()]).toEqual([['x', 5], ['y', 5]]);
    });
});

describe('the split of the real generation test files', () => {
    const real_durations: Record<string, number> = JSON.parse(fs.readFileSync(durations_path, 'utf8'));
    const discovered_paths = discoverGenerationFiles(package_root);
    const discovered_specs = discovered_paths.map(rel_path => makeSpec(rel_path));
    const keysOf = (shards: TestSpecification[][]) => shards.map(shard => shard.map(spec => specKey(spec)));

    /** The keys of `assignShards` on the files, each at its path's measured seconds or the median */
    function expectedShards(specs: readonly TestSpecification[], count: number, durations: Readonly<Record<string, number>>): string[][] {
        const pathOf = (spec: TestSpecification) => path.relative(package_root, spec.moduleId).split(path.sep).join('/');
        const seconds = secondsOf([...new Set(specs.map(pathOf))], durations);
        return assignShards(specs.map(spec => ({ key: specKey(spec), seconds: seconds.get(pathOf(spec))! })), count).map(shard => shard.map(item => item.key));
    }

    beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    it('holds every file once and follows the measured durations', async () => {
        expect(discovered_paths.length).toBeGreaterThan(0);
        for (const count of [4, 5, 6, 7]) {
            const shards = keysOf(await runAllShards(discovered_specs, count));
            expect(shards.flat().sort(), `count=${count}`).toEqual(discovered_paths.map(rel_path => `generation:${rel_path}`).sort());
            expect(shards, `count=${count}`).toEqual(expectedShards(discovered_specs, count, real_durations));
        }
    });

    it('is the same when the input order is reversed', async () => {
        expect(keysOf(await runAllShards([...discovered_specs].reverse(), 6))).toEqual(keysOf(await runAllShards(discovered_specs, 6)));
    });

    it('places a new file without a measured duration once, at the median', async () => {
        const new_path = 'src/crafting/unpriced-synthetic-file.generation.test.ts';
        const specs = [...discovered_specs, makeSpec(new_path)];
        const shards = keysOf(await runAllShards(specs, 6));
        expect(shards.flat().filter(key => key === `generation:${new_path}`)).toHaveLength(1);
        expect(shards).toEqual(expectedShards(specs, 6, real_durations));
    });

    it('throws on a duplicate file rather than dropping it', async () => {
        await expect(runAllShards([...discovered_specs, makeSpec(discovered_paths[0])], 6)).rejects.toThrow();
    });

    it('splits a run of several projects by the durations of each', async () => {
        const unit_durations: Record<string, number> = JSON.parse(fs.readFileSync(path.join(package_root, 'ci/unit-durations.json'), 'utf8'));
        const mixed = [...discovered_specs, makeSpec('tests/ci/duration-sequencer.test.ts', 'unit')];
        expect(keysOf(await runAllShards(mixed, 6))).toEqual(expectedShards(mixed, 6, { ...real_durations, ...unit_durations }));

        // a file can run in two projects
        const unit_and_replay = [
            makeSpec('tests/ci/duration-sequencer.test.ts', 'unit'),
            makeSpec('src/crafting/clock-controls.test.ts', 'unit'),
            makeSpec('tests/core/replay-a.test.ts', 'core-replay'),
            makeSpec('tests/core/replay-b.test.ts', 'core-replay'),
            makeSpec('src/crafting/clock-controls.test.ts', 'core-replay'),
        ];
        expect(keysOf(await runAllShards(unit_and_replay, 4))).toEqual(expectedShards(unit_and_replay, 4, unit_durations));
    });
});

const workflow = readWorkflow(fs.readFileSync(test_yml_path, 'utf8'));
const unit = vitestOptions(workflow.step('unit-shards', 'Unit tests').run!);
const generation = vitestOptions(workflow.step('generation-shards', 'Generation tests').run!);

describe('.github/workflows/test.yml generation-shards wiring', () => {
    const expectUpload = (step: Step) => {
        // the action trims its inputs, so the final line break of a block text makes no difference
        const input = (key: string) => String(step.with![key]).replace(/\n$/, '');
        expect(input('name')).toBe('generation-test-results-${{ matrix.shard }}');
        expect(input('path')).toBe('clock-generator/.scratch/test-results/generation.*');
    };

    it('writes a report for people and two files', () => {
        // test-workflow.test.ts checks the shard, which the matrix decides, and that the upload takes these files
        const { shard: _, ...options } = generation;
        expect(options).toEqual({
            project: ['generation'],
            reporter: ['default', 'json', 'junit'],
            'outputFile.json': '.scratch/test-results/generation.json',
            'outputFile.junit': '.scratch/test-results/generation.xml',
        });
        expectUpload(workflow.step('generation-shards', 'Generation timing report'));
    });

    const name = 'generation-test-results-${{ matrix.shard }}';
    const files = 'clock-generator/.scratch/test-results/generation.*';
    // a small workflow of its own, which goes through the same reading as the real one
    const readUpload = (inputs: Step['with']) => readWorkflow(JSON.stringify({ jobs: { a: { steps: [{ name: 'Upload', with: inputs }] } } })).step('a', 'Upload');

    it.each([
        ['its own name and files', name, files],
        ['no spaces in the braces', 'generation-test-results-${{matrix.shard}}', files],
        ['a final line break of the path', name, `${files}\n`],
        ['a final line break of the name', `${name}\n`, files],
    ])('takes the upload with %s', (_, name, path) => {
        expectUpload(readUpload({ name, path }));
    });

    it.each([
        ['a name without the matrix', 'generation-test-results', files],
        ['another name for each shard', 'generation-results-${{ matrix.shard }}', files],
        ['a space before the expression', 'generation-test-results- ${{ matrix.shard }}', files],
        ['a space after the name', `${name} `, files],
        ['another folder', name, 'clock-generator/.scratch/results/generation.*'],
        ['another file pattern', name, 'clock-generator/.scratch/test-results/generation.json'],
        ['a space in the path', name, 'clock-generator/.scratch/test-results/ generation.*'],
        ['a second path', name, `${files}\nclock-generator/dist`],
    ])('refuses the upload with %s', (_, name, path) => {
        expect(() => expectUpload(readUpload({ name, path }))).toThrow();
    });

    it.each(['src/one.test.ts', '--passWithNoTests', '|| true', '| tee log'])('does not read a command that ends with %s', end => {
        expect(() => vitestOptions(`npx --no-install vitest run --project unit ${end}`)).toThrow();
    });
});

describe('the projects that the shards of test.yml select', () => {
    const configured = (unit_config.test!.projects as TestProjectInlineConfiguration[]).map(project => String(project.test!.name));

    const expectEveryProject = (...suites: ReturnType<typeof vitestOptions>[]) => {
        // Vitest passes over a name that no project has when another one is there
        expect(suites.flatMap(({ project }) => project ?? []).sort()).toEqual([...configured].sort());
    };

    it('are those of vitest.config.ts, each in one suite', () => {
        expectEveryProject(unit, generation);
    });

    // the other suite has the rest of the projects
    describe.each([['unit tests', configured.filter(name => name !== 'generation')], ['generation tests', ['generation']]])('of the %s', (_, own) => {
        const read = (names: string[]) => vitestOptions(['npx --no-install vitest run --reporter=default', ...names.map(name => `--project ${name}`)].join(' '));
        const rest = read(configured.filter(name => !own.includes(name)));

        it('are taken as they are, and refused with another or a missing one', () => {
            expectEveryProject(read(own), rest);
            expect(() => expectEveryProject(read([...own.slice(1), 'other']), rest)).toThrow();
            expect(() => expectEveryProject(read(own.slice(1)), rest)).toThrow();
        });
    });

    it('have a test file each', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listed-tests-'));
        try {
            const list = path.join(dir, 'files.json');
            const selected = [...unit.project!, ...generation.project!];
            const { status, output } = runVitest(package_root, ['list', '--filesOnly', `--json=${list}`, ...selected.flatMap(name => ['--project', name])]);
            expect(status, output).toBe(0);
            const files = JSON.parse(fs.readFileSync(list, 'utf8')) as Record<string, string>[];
            expect(selected.filter(name => !files.some(file => file['projectName'] === name))).toEqual([]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

// The installed Vitest and the real sequencer on small projects: only the exit code tells CI what became of a run
describe('a run of Vitest with the sequencer', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sharded-run-')));
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
    const write = (name: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    };
    write('vitest.config.mts', `import sequencer from ${JSON.stringify(path.join(package_root, 'ci/duration-sequencer.ts'))};
export default { test: { globals: true, sequence: { sequencer }, projects: ['full', 'other', 'empty', 'failing', 'broken', 'half', 'skipped', 'mixed'].map(name => ({ extends: true, test: { name, include: [name + '/*.test.ts'] } })) } };
`);
    for (const file of ['full/a', 'full/b', 'other/a']) write(`${file}.test.ts`, `it('passes', () => {});`);
    for (const file of ['failing/a', 'failing/b']) write(`${file}.test.ts`, `it('fails', () => { throw new Error('planted failure'); });`);
    write('broken/a.test.ts', `throw new Error('planted import failure');`);
    // files of equal weight go to the shards in turn: the first shard has `half/a`, and each shard has one skipped file of `mixed`
    for (const file of ['half/a', 'skipped/a', 'mixed/a', 'mixed/b']) write(`${file}.test.ts`, `it.skip('is skipped', () => {});`);
    for (const file of ['half/b', 'mixed/c', 'mixed/d']) write(`${file}.test.ts`, `it('passes', () => {}); it.skip('is skipped', () => {});`);
    /** What the steps of test.yml that run a suite set, and a run on a developer's machine does not */
    const required = { TESTS_REQUIRED: '1' };
    const run = (env: Record<string, string>, projects: string[], ...args: string[]) => runVitest(dir, ['run', ...projects.flatMap(name => ['--project', name]), ...args], env);

    const report_files = [generation['outputFile.json']!, generation['outputFile.junit']!];
    /** A run with the reporters of the generation shards, and the text of the files they write */
    const runWithReports = (env: Record<string, string>, projects: string[], ...args: string[]) => {
        const done = run(env, projects, ...args, ...generation.reporter!.map(name => `--reporter=${name}`), `--outputFile.json=${report_files[0]}`, `--outputFile.junit=${report_files[1]}`);
        const reports = report_files.map(file => fs.readFileSync(path.join(dir, file), 'utf8'));
        for (const file of report_files) fs.rmSync(path.join(dir, file));
        return { ...done, reports };
    };
    const no_file = 'No test file in the project';
    const no_test_ran = 'executed no test';

    describe.each<[string, string[], string[], string]>([
        ['an empty project in the first shard', ['full', 'empty'], ['--shard=1/2'], `${no_file} empty:`],
        ['an empty project in the second shard', ['full', 'empty'], ['--shard=2/2'], `${no_file} empty:`],
        ['an empty project without shards', ['full', 'empty'], [], `${no_file} empty:`],
        ['a project that a file filter leaves without files', ['full', 'other'], ['--shard=1/2', 'full/'], `${no_file} other:`],
        ['a shard with only skipped tests', ['half'], ['--shard=1/2'], `Shard 1 of 2 ${no_test_ran} of the project half:`],
        ['a shard with only skipped tests, which a file filter selects', ['half'], ['--shard=1/2', 'half/'], `Shard 1 of 2 ${no_test_ran} of the project half:`],
        ['a name filter that matches nothing', ['half'], ['--shard=2/2', '-t', 'no such test'], `Shard 2 of 2 ${no_test_ran} of the project half:`],
        ['only skipped tests without shards', ['skipped'], [], `The run ${no_test_ran} of the project skipped:`],
        ['a skipping project beside one that passes', ['full', 'skipped'], ['--shard=1/2'], `Shard 1 of 2 ${no_test_ran} of the project skipped:`],
    ])('with %s', (_, projects, args, message) => {
        it('fails where tests are required, names the project and writes the reports', () => {
            const { status, output, reports } = runWithReports(required, projects, ...args);
            expect(output).toContain(message);
            // one message, about that project only
            expect(output.match(new RegExp(`${no_file}|${no_test_ran}`, 'g'))).toHaveLength(1);
            for (const report of reports) expect(report).toMatch(/passes|is skipped/);
            expect(status).toBe(1);
        });

        it('passes where they are not, as Vitest alone does', () => {
            const { status, output } = run({}, projects, ...args);
            expect(output).not.toMatch(new RegExp(`${no_file}|${no_test_ran}`));
            expect(status, output).toBe(0);
        });
    });

    it('takes no other value of the variable for required', () => {
        for (const value of ['', '0', 'true']) expect(run({ TESTS_REQUIRED: value }, ['skipped', 'empty']), value).toMatchObject({ status: 0 });
    });

    it('says why it fails whatever the reporter', () => {
        const { status, output } = run(required, ['skipped', 'empty'], '--reporter=json', '--silent');
        expect(output).toContain(`${no_file} empty:`);
        expect(output).toContain(`${no_test_ran} of the project skipped:`);
        expect(status).toBe(1);
    });

    it('passes when each selected project has a test file, also one that is in the other shard', () => {
        const outputs = [1, 2].map(index => {
            const { status, output } = run(required, ['full', 'other'], `--shard=${index}/2`, '--reporter=verbose');
            expect(status, output).toBe(0);
            return output;
        });
        expect(outputs.filter(output => output.includes('✓ |other|'))).toHaveLength(1);
    });

    it('passes a shard in which some tests of a project are skipped and one runs', () => {
        for (const index of [1, 2]) {
            const { status, output } = run(required, ['mixed'], `--shard=${index}/2`);
            expect(output, `shard ${index}`).toMatch(/Test Files +1 passed \| 1 skipped/);
            expect(status, `shard ${index}`).toBe(0);
        }
    });

    it('fails when there are fewer test files than shards', () => {
        expect(run({}, ['other'], '--shard=2/2')).toMatchObject({ status: 1 });
    });

    it('fails after a failed test and still writes the reports of the generation shards', () => {
        const { status, output, reports } = runWithReports(required, ['failing'], '--shard=1/2');
        expect(status).toBe(1);
        expect(output).not.toContain(no_test_ran);
        for (const report of reports) expect(report).toContain('planted failure');
    });

    it('leaves a file that cannot be loaded its own message', () => {
        const { status, output } = run(required, ['broken', 'full'], '--shard=1/2');
        expect(output).toContain('planted import failure');
        expect(output).not.toContain(no_test_ran);
        expect(status).toBe(1);
    });
});
