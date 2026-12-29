import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestProjectInlineConfiguration } from 'vitest/config';
import type { TestSpecification } from 'vitest/node';
import { runVitest } from './run-vitest';
import { readWorkflow, vitestOptions } from './workflow';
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
    const upload = workflow.step('generation-shards', 'Generation timing report').with!;

    it('writes a report for people, and two files that the upload takes', () => {
        // test-workflow.test.ts checks the shard, which the matrix decides
        const { shard: _, ...options } = generation;
        expect(options).toEqual({
            project: ['generation'],
            reporter: ['default', 'json', 'junit'],
            'outputFile.json': '.scratch/test-results/generation.json',
            'outputFile.junit': '.scratch/test-results/generation.xml',
        });
        expect(upload.name).toBe('generation-test-results-${{ matrix.shard }}');
        expect(upload.path).toBe('clock-generator/.scratch/test-results/generation.*');
        // the command runs in the folder of the engine, and the upload reads its path from the root
        for (const file of [options['outputFile.json']!, options['outputFile.junit']!]) {
            expect(path.posix.matchesGlob(path.posix.join('clock-generator', file), String(upload.path)), file).toBe(true);
        }
    });

    it.each(['src/one.test.ts', '--passWithNoTests', '|| true', '| tee log'])('does not read a command that ends with %s', end => {
        expect(() => vitestOptions(`npx --no-install vitest run --project unit ${end}`)).toThrow();
    });
});

describe('the projects that the shards of test.yml select', () => {
    const configured = (unit_config.test!.projects as TestProjectInlineConfiguration[]).map(project => String(project.test!.name));

    it('are those of vitest.config.ts, each in one suite', () => {
        // Vitest passes over a name that no project has when another one is there
        expect([...unit.project!, ...generation.project!].sort()).toEqual([...configured].sort());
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
export default { test: { globals: true, sequence: { sequencer }, projects: ['full', 'other', 'empty', 'failing'].map(name => ({ extends: true, test: { name, include: [name + '/*.test.ts'] } })) } };
`);
    for (const file of ['full/a', 'full/b', 'other/a']) write(`${file}.test.ts`, `it('passes', () => {});`);
    for (const file of ['failing/a', 'failing/b']) write(`${file}.test.ts`, `it('fails', () => { throw new Error('planted failure'); });`);
    const run = (projects: string[], ...args: string[]) => runVitest(dir, ['run', ...projects.flatMap(name => ['--project', name]), ...args]);

    it.each([1, 2])('fails shard %i of 2 when a selected project has no test file, and names the project', index => {
        const { status, output } = run(['full', 'empty'], `--shard=${index}/2`);
        expect(output).toContain('No test file in the project empty');
        expect(output).not.toContain('No test file in the project full');
        expect(status).toBe(1);
    });

    it('passes when each selected project has a test file, also one that is in the other shard', () => {
        for (const index of [1, 2]) expect(run(['full', 'other'], `--shard=${index}/2`), `shard ${index}`).toMatchObject({ status: 0 });
    });

    it('leaves a run without shards and one with a file filter as they are', () => {
        expect(run(['full', 'empty'])).toMatchObject({ status: 0 });
        expect(run(['full', 'empty'], '--shard=1/2', 'full/')).toMatchObject({ status: 0 });
        expect(run(['full', 'other'], '--shard=1/2', 'full/')).toMatchObject({ status: 0 });
    });

    it('fails when there are fewer test files than shards', () => {
        expect(run(['other'], '--shard=2/2')).toMatchObject({ status: 1 });
    });

    it('fails after a failed test and still writes the reports of the generation shards', () => {
        const files = [generation['outputFile.json']!, generation['outputFile.junit']!];
        const { status } = run(['failing'], '--shard=1/2', ...generation.reporter!.map(name => `--reporter=${name}`),
            `--outputFile.json=${files[0]}`, `--outputFile.junit=${files[1]}`);
        expect(status).toBe(1);
        for (const file of files) expect(fs.readFileSync(path.join(dir, file), 'utf8'), file).toContain('planted failure');
    });
});
