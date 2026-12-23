import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TestSpecification } from 'vitest/node';
import { readWorkflow } from './workflow';
import DurationSequencer, {
    TAKT_80_WITNESS_KEY,
    assignShards,
    estimatedSeconds,
    planShards,
    secondsOf,
    type ShardItem,
} from '../../ci/duration-sequencer';

const package_root = path.resolve(__dirname, '../..');
const repo_root = path.resolve(package_root, '..');
const durations_path = path.join(package_root, 'ci/generation-durations.json');
const test_yml_path = path.join(repo_root, '.github/workflows/test.yml');

const TAKT_80_PATH = 'src/crafting/takt-output-witness-80.generation.test.ts';
const TAKT_80_KEY = TAKT_80_WITNESS_KEY;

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

function mockGenerationDurations(durations: Record<string, number>): void {
    const realReadFileSync = fs.readFileSync;
    const serialized = JSON.stringify(durations);
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file_path: fs.PathOrFileDescriptor, options?: unknown) => {
        if (typeof file_path === 'string' && path.resolve(file_path) === path.resolve(durations_path)) {
            return serialized;
        }
        return realReadFileSync(file_path, options as never);
    }) as typeof fs.readFileSync);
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

describe('Takt 80 reserved Gen 1 placement and coverage', () => {
    const real_durations: Record<string, number> = JSON.parse(fs.readFileSync(durations_path, 'utf8'));
    const discovered_paths = discoverGenerationFiles(package_root);
    const discovered_specs = discovered_paths.map(rel_path => makeSpec(rel_path, 'generation'));

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function expectedRestShards(paths: readonly string[], durations: Readonly<Record<string, number>>): string[][] {
        const by_path = secondsOf(paths, durations);
        const rest: ShardItem[] = paths
            .filter(rel_path => rel_path !== TAKT_80_PATH)
            .map(rel_path => ({ key: `generation:${rel_path}`, seconds: by_path.get(rel_path)! }));
        return assignShards(rest, 5).map(shard => shard.map(item => item.key));
    }

    it('places Takt 80 alone on Gen 1 and balances the rest across Gen 2–6 with full 1-to-1 coverage', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        expect(discovered_paths.length).toBeGreaterThan(0);
        expect(discovered_paths).toContain(TAKT_80_PATH);

        const shards = await runAllShards(discovered_specs, 6);
        const shard_keys = shards.map(shard => shard.map(spec => specKey(spec)));

        // Compare sorted concatenated project:path keys, preserving duplicates
        const all_assigned = shard_keys.flat().sort();
        const expected_all = discovered_paths.map(rel_path => `generation:${rel_path}`).sort();
        expect(all_assigned).toEqual(expected_all);

        expect(shard_keys[0]).toEqual([TAKT_80_KEY]);
        expect(shard_keys.slice(1)).toEqual(expectedRestShards(discovered_paths, real_durations));

        // Matches the shared planner directly
        const by_path = secondsOf(discovered_paths, real_durations);
        const planned = planShards(
            discovered_paths.map(rel_path => ({ key: `generation:${rel_path}`, seconds: by_path.get(rel_path)! })),
            6,
            new Set(['generation']),
        );
        expect(planned.map(shard => shard.map(item => item.key))).toEqual(shard_keys);
    });

    it('produces identical shards when input order is reversed', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const forward = (await runAllShards(discovered_specs, 6)).map(shard => shard.map(spec => specKey(spec)));
        const reversed = (await runAllShards([...discovered_specs].reverse(), 6)).map(shard => shard.map(spec => specKey(spec)));
        expect(reversed).toEqual(forward);
    });

    it('keeps Takt 80 alone on Gen 1 when repriced to 746.1 s in memory', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const repriced = { ...real_durations, [TAKT_80_PATH]: 746.1 };
        mockGenerationDurations(repriced);

        const shards = await runAllShards(discovered_specs, 6);
        const shard_keys = shards.map(shard => shard.map(spec => specKey(spec)));

        expect(shard_keys.flat().sort()).toEqual(discovered_paths.map(rel_path => `generation:${rel_path}`).sort());
        expect(shard_keys[0]).toEqual([TAKT_80_KEY]);
        expect(shard_keys.slice(1)).toEqual(expectedRestShards(discovered_paths, repriced));
    });

    it('keeps Takt 80 alone on Gen 1 when omitted from the durations map (median pricing)', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const without_takt = { ...real_durations };
        delete without_takt[TAKT_80_PATH];
        mockGenerationDurations(without_takt);

        const shards = await runAllShards(discovered_specs, 6);
        const shard_keys = shards.map(shard => shard.map(spec => specKey(spec)));

        expect(shard_keys.flat().sort()).toEqual(discovered_paths.map(rel_path => `generation:${rel_path}`).sort());
        expect(shard_keys[0]).toEqual([TAKT_80_KEY]);
        expect(shard_keys.slice(1)).toEqual(expectedRestShards(discovered_paths, without_takt));
    });

    it('places an unpriced new file once in Gen 2–6 at the full-table median while keeping Gen 1 solely Takt 80', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const new_path = 'src/crafting/unpriced-synthetic-file.generation.test.ts';
        const new_key = `generation:${new_path}`;
        const extended_paths = [...discovered_paths, new_path];
        const extended_specs = extended_paths.map(rel_path => makeSpec(rel_path, 'generation'));

        const shards = await runAllShards(extended_specs, 6);
        const shard_keys = shards.map(shard => shard.map(spec => specKey(spec)));

        expect(shard_keys.flat().sort()).toEqual(extended_paths.map(rel_path => `generation:${rel_path}`).sort());
        expect(shard_keys[0]).toEqual([TAKT_80_KEY]);
        expect(shard_keys.slice(1)).toEqual(expectedRestShards(extended_paths, real_durations));
        const occurrences = shard_keys.slice(1).flat().filter(key => key === new_key);
        expect(occurrences).toEqual([new_key]);
    });

    it('throws on duplicate keys (including a duplicate Takt 80 key) rather than dropping a file', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const dup_ordinary = [...discovered_specs, makeSpec(discovered_paths[0], 'generation')];
        await expect(runAllShards(dup_ordinary, 6)).rejects.toThrow();

        const dup_takt = [...discovered_specs, makeSpec(TAKT_80_PATH, 'generation')];
        await expect(runAllShards(dup_takt, 6)).rejects.toThrow();

        expect(() => planShards([
            { key: TAKT_80_KEY, seconds: 998.2 },
            { key: TAKT_80_KEY, seconds: 998.2 },
        ], 6, new Set(['generation']))).toThrow();
        expect(() => planShards([
            { key: 'generation:a.generation.test.ts', seconds: 10 },
            { key: 'generation:a.generation.test.ts', seconds: 10 },
        ], 6, new Set(['generation']))).toThrow();
    });

    it('keeps placement independent of github.event_name', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const runs: string[][][] = [];
            for (const event of ['pull_request', 'workflow_dispatch', 'push']) {
                vi.stubEnv('GITHUB_EVENT_NAME', event);
                const shards = await runAllShards(discovered_specs, 6);
                runs.push(shards.map(shard => shard.map(spec => specKey(spec))));
            }
            expect(runs[1]).toEqual(runs[0]);
            expect(runs[2]).toEqual(runs[0]);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('falls back to ordinary assignShards when Takt 80 is absent from a 6-shard generation run', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const without_takt_paths = discovered_paths.filter(rel_path => rel_path !== TAKT_80_PATH);
        const without_takt_specs = without_takt_paths.map(rel_path => makeSpec(rel_path, 'generation'));

        const shards = await runAllShards(without_takt_specs, 6);
        const shard_keys = shards.map(shard => shard.map(spec => specKey(spec)));

        const by_path = secondsOf(without_takt_paths, real_durations);
        const expected = assignShards(
            without_takt_paths.map(rel_path => ({ key: `generation:${rel_path}`, seconds: by_path.get(rel_path)! })),
            6,
        ).map(shard => shard.map(item => item.key));
        expect(shard_keys).toEqual(expected);
    });

    it('preserves existing assignShards split for unit, core-replay, mixed-project runs, and shard counts !== 6', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});

        // Different shard counts for generation (e.g. 4, 5, 7) with repriced Takt 80 at 746.1 s
        const repriced = { ...real_durations, [TAKT_80_PATH]: 746.1 };
        mockGenerationDurations(repriced);
        for (const count of [4, 5, 7]) {
            const shards = await runAllShards(discovered_specs, count);
            const shard_keys = shards.map(shard => shard.map(spec => specKey(spec)));
            const by_path = secondsOf(discovered_paths, repriced);
            const expected = assignShards(
                discovered_paths.map(rel_path => ({ key: `generation:${rel_path}`, seconds: by_path.get(rel_path)! })),
                count,
            ).map(shard => shard.map(item => item.key));
            expect(shard_keys, `count=${count}`).toEqual(expected);
        }

        // Mixed-project run (generation + unit) with count = 6
        // More files than shards, so a Gen 1 reservation would differ from the ordinary split
        const mixed_specs = [...discovered_specs, makeSpec('tests/ci/duration-sequencer.test.ts', 'unit')];
        const mixed_shards = await runAllShards(mixed_specs, 6);
        const mixed_keys = mixed_shards.map(shard => shard.map(spec => specKey(spec)));
        const unit_durations: Record<string, number> = JSON.parse(
            fs.readFileSync(path.join(package_root, 'ci/unit-durations.json'), 'utf8'),
        );
        const combined_by_path = { ...repriced, ...unit_durations };
        const mixed_rel_paths = [...new Set(mixed_specs.map(s => path.relative(package_root, s.moduleId).split(path.sep).join('/')))];
        const mixed_seconds = secondsOf(mixed_rel_paths, combined_by_path);
        const expected_mixed = assignShards(
            mixed_specs.map(s => {
                const rel = path.relative(package_root, s.moduleId).split(path.sep).join('/');
                return { key: `${s.project.name}:${rel}`, seconds: mixed_seconds.get(rel)! };
            }),
            6,
        ).map(shard => shard.map(item => item.key));
        expect(mixed_keys).toEqual(expected_mixed);
        const mixed_takt_shard = mixed_keys.find(shard => shard.includes(TAKT_80_WITNESS_KEY))!;
        expect(mixed_takt_shard.length).toBeGreaterThan(1);

        // Ordinary unit + core-replay run (count = 4)
        const unit_specs = [
            makeSpec('tests/ci/duration-sequencer.test.ts', 'unit'),
            makeSpec('src/crafting/clock-controls.test.ts', 'unit'),
            makeSpec('tests/core/replay-a.test.ts', 'core-replay'),
            makeSpec('tests/core/replay-b.test.ts', 'core-replay'),
            makeSpec('src/crafting/clock-controls.test.ts', 'core-replay'),
        ];
        const unit_shards = await runAllShards(unit_specs, 4);
        const unit_keys = unit_shards.map(shard => shard.map(spec => specKey(spec)));
        const unit_rel_paths = [...new Set(unit_specs.map(s => path.relative(package_root, s.moduleId).split(path.sep).join('/')))];
        const unit_secs = secondsOf(unit_rel_paths, unit_durations);
        const expected_unit = assignShards(
            unit_specs.map(s => {
                const rel = path.relative(package_root, s.moduleId).split(path.sep).join('/');
                return { key: `${s.project.name}:${rel}`, seconds: unit_secs.get(rel)! };
            }),
            4,
        ).map(shard => shard.map(item => item.key));
        expect(unit_keys).toEqual(expected_unit);
    });
});

describe('.github/workflows/test.yml generation-shards wiring', () => {
    const workflow_text = fs.readFileSync(test_yml_path, 'utf8');
    const workflow = readWorkflow(workflow_text);
    const generation = workflow.step('generation-shards', 'Generation tests');
    const upload = workflow.step('generation-shards', 'Generation timing report');

    it('preserves shard flag, all reporters, output files, and artifact upload', () => {
        expect(generation.run).toContain('--shard=${{ matrix.shard }}/${{ strategy.job-total }}');
        expect(generation.run).toContain('--reporter=default');
        expect(generation.run).toContain('--reporter=json --outputFile.json=.scratch/test-results/generation.json');
        expect(generation.run).toContain('--reporter=junit --outputFile.junit=.scratch/test-results/generation.xml');
        expect(upload.with?.name).toBe('generation-test-results-${{ matrix.shard }}');
        expect(upload.with?.path).toBe('clock-generator/.scratch/test-results/generation.*');
    });
});
