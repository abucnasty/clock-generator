import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestSpecification } from 'vitest/node';
import { readWorkflow } from './workflow';
import DurationSequencer, { assignShards, estimatedSeconds, secondsOf } from '../../ci/duration-sequencer';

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

describe('.github/workflows/test.yml generation-shards wiring', () => {
    const workflow_text = fs.readFileSync(test_yml_path, 'utf8');
    const workflow = readWorkflow(workflow_text);
    const generation = workflow.step('generation-shards', 'Generation tests');
    const upload = workflow.step('generation-shards', 'Generation timing report');

    it('never sets CORE_BATCH_THREADS at workflow, job, or non-generation-shards level', () => {
        expect(workflow_text).not.toContain('CORE_BATCH_THREADS');
    });

    it('preserves shard flag, all reporters, output files, and artifact upload', () => {
        expect(generation.run).toContain('--shard=${{ matrix.shard }}/${{ strategy.job-total }}');
        expect(generation.run).toContain('--reporter=default');
        expect(generation.run).toContain('--reporter=json --outputFile.json=.scratch/test-results/generation.json');
        expect(generation.run).toContain('--reporter=junit --outputFile.junit=.scratch/test-results/generation.xml');
        expect(upload.with?.name).toBe('generation-test-results-${{ matrix.shard }}');
        expect(upload.with?.path).toBe('clock-generator/.scratch/test-results/generation.*');
    });
});
