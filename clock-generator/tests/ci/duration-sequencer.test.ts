import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TestSpecification } from 'vitest/node';
import DurationSequencer, {
    TAKT_80_WITNESS_KEY,
    applyCoreBatchThreads,
    assignShards,
    estimatedSeconds,
    planShards,
    resolveCoreBatchThreads,
    secondsOf,
    type BatchThreadsContext,
    type BatchThreadsDecision,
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

/** The text of one job in a GitHub Actions workflow: from `  <id>:` to the next job or EOF */
function jobBody(text: string, id: string): string {
    const lines = text.split('\n');
    const start = lines.findIndex(line => line === `  ${id}:`);
    if (start < 0) return '';
    const next = lines.findIndex((line, index) => index > start && /^ {2}[\w-]+:\s*$/.test(line));
    return lines.slice(start, next < 0 ? undefined : next).join('\n');
}

/** The text of one step inside a job body */
function stepBody(job_text: string, name: string): string {
    const lines = job_text.split('\n');
    const start = lines.findIndex(line => line.trim() === `- name: ${name}`);
    if (start < 0) return '';
    const next = lines.findIndex((line, index) => index > start && /^ {6}-\s/.test(line));
    return lines.slice(start, next < 0 ? undefined : next).join('\n');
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

    it('keeps placement independent of github.event_name and CORE_BATCH_THREADS', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const saved_event = process.env.GITHUB_EVENT_NAME;
        const saved_gate = process.env.CI_GENERATION_BATCH_THREADS_PR;
        const saved_threads = process.env.CORE_BATCH_THREADS;
        try {
            const runs: string[][][] = [];
            for (const env_case of [
                { GITHUB_EVENT_NAME: 'pull_request', CI_GENERATION_BATCH_THREADS_PR: 'true', CORE_BATCH_THREADS: undefined },
                { GITHUB_EVENT_NAME: 'workflow_dispatch', CI_GENERATION_BATCH_THREADS_PR: 'false', CORE_BATCH_THREADS: undefined },
                { GITHUB_EVENT_NAME: 'push', CI_GENERATION_BATCH_THREADS_PR: 'false', CORE_BATCH_THREADS: '1' },
            ]) {
                if (env_case.GITHUB_EVENT_NAME === undefined) delete process.env.GITHUB_EVENT_NAME;
                else process.env.GITHUB_EVENT_NAME = env_case.GITHUB_EVENT_NAME;
                if (env_case.CI_GENERATION_BATCH_THREADS_PR === undefined) delete process.env.CI_GENERATION_BATCH_THREADS_PR;
                else process.env.CI_GENERATION_BATCH_THREADS_PR = env_case.CI_GENERATION_BATCH_THREADS_PR;
                if (env_case.CORE_BATCH_THREADS === undefined) delete process.env.CORE_BATCH_THREADS;
                else process.env.CORE_BATCH_THREADS = env_case.CORE_BATCH_THREADS;

                const shards = await runAllShards(discovered_specs, 6);
                runs.push(shards.map(shard => shard.map(spec => specKey(spec))));
            }
            expect(runs[1]).toEqual(runs[0]);
            expect(runs[2]).toEqual(runs[0]);
        } finally {
            if (saved_event === undefined) delete process.env.GITHUB_EVENT_NAME;
            else process.env.GITHUB_EVENT_NAME = saved_event;
            if (saved_gate === undefined) delete process.env.CI_GENERATION_BATCH_THREADS_PR;
            else process.env.CI_GENERATION_BATCH_THREADS_PR = saved_gate;
            if (saved_threads === undefined) delete process.env.CORE_BATCH_THREADS;
            else process.env.CORE_BATCH_THREADS = saved_threads;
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

describe('CORE_BATCH_THREADS selection and worker propagation', () => {
    const takt_item: ShardItem = { key: TAKT_80_KEY, seconds: 998.2 };
    const other_item: ShardItem = { key: 'generation:src/crafting/proof-continuation.generation.test.ts', seconds: 494.8 };

    it('sets CORE_BATCH_THREADS=4 only for the Takt 80 singleton on a PR run with >= 4 usable CPUs', () => {
        const env: NodeJS.ProcessEnv = {
            CI_GENERATION_BATCH_THREADS_PR: 'true',
            GITHUB_EVENT_NAME: 'pull_request',
        };
        const decision: BatchThreadsDecision = applyCoreBatchThreads([takt_item], env, 4);
        expect(decision.override).toBe('4');
        expect(decision.effective).toBe('4');
        expect(decision.log_label).toContain('CORE_BATCH_THREADS=4');
        expect(env.CORE_BATCH_THREADS).toBe('4');

        // Also eligible at higher CPU counts
        const ctx16: BatchThreadsContext = {
            selected: [takt_item],
            env: {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
            },
            available_parallelism: 16,
        };
        expect(resolveCoreBatchThreads(ctx16).override).toBe('4');
    });

    it('leaves an already-set CORE_BATCH_THREADS untouched', () => {
        for (const preset of ['1', '2', '8']) {
            const env: NodeJS.ProcessEnv = {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
                CORE_BATCH_THREADS: preset,
            };
            const decision = applyCoreBatchThreads([takt_item], env, 4);
            expect(decision.override).toBeUndefined();
            expect(decision.effective).toBe(preset);
            expect(env.CORE_BATCH_THREADS).toBe(preset);
        }
    });

    it('leaves CORE_BATCH_THREADS unset for mixed assignments, other singletons, missing target, < 4 CPUs, and non-PR events', () => {
        const cases: Array<{ name: string; selected: ShardItem[]; env: NodeJS.ProcessEnv; cpus: number }> = [
            {
                name: 'mixed assignment containing Takt 80',
                selected: [takt_item, other_item],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 4,
            },
            {
                name: 'another singleton',
                selected: [other_item],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 4,
            },
            {
                name: 'missing target (empty shard)',
                selected: [],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 4,
            },
            {
                name: 'fewer than 4 CPUs (3)',
                selected: [takt_item],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 3,
            },
            {
                name: 'fewer than 4 CPUs (1)',
                selected: [takt_item],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 1,
            },
            {
                name: 'workflow_dispatch event (gate false)',
                selected: [takt_item],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'false', GITHUB_EVENT_NAME: 'workflow_dispatch' },
                cpus: 4,
            },
            {
                name: 'workflow_dispatch event (even if gate true)',
                selected: [takt_item],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch' },
                cpus: 4,
            },
            {
                name: 'push event (gate false)',
                selected: [takt_item],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'false', GITHUB_EVENT_NAME: 'push' },
                cpus: 4,
            },
            {
                name: 'push event (even if gate true)',
                selected: [takt_item],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'push' },
                cpus: 4,
            },
            {
                name: 'pull_request without step gate',
                selected: [takt_item],
                env: { GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 4,
            },
            {
                name: 'clean local environment',
                selected: [takt_item],
                env: {},
                cpus: 4,
            },
        ];

        for (const test_case of cases) {
            const env: NodeJS.ProcessEnv = { ...test_case.env };
            const decision = applyCoreBatchThreads(test_case.selected, env, test_case.cpus);
            expect(decision.override, test_case.name).toBeUndefined();
            expect(decision.effective, test_case.name).toBeUndefined();
            expect(env.CORE_BATCH_THREADS, test_case.name).toBeUndefined();
        }
    });

    it.skipIf(os.availableParallelism() < 4)('propagates CORE_BATCH_THREADS=4 into a real spawned Vitest worker only when eligible', () => {

        const scratch_base = path.join(package_root, '.scratch');
        fs.mkdirSync(scratch_base, { recursive: true });
        const probe_dir = fs.mkdtempSync(path.join(scratch_base, 'duration-sequencer-probe-'));

        try {
            const crafting_dir = path.join(probe_dir, 'src/crafting');
            fs.mkdirSync(crafting_dir, { recursive: true });

            const sequencer_import_path = path.relative(probe_dir, path.join(package_root, 'ci/duration-sequencer')).split(path.sep).join('/');
            const config_path = path.join(probe_dir, 'vitest.probe.config.ts');
            fs.writeFileSync(
                config_path,
                [
                    "import { defineConfig } from 'vitest/config';",
                    `import DurationSequencer from '${sequencer_import_path}';`,
                    'export default defineConfig({',
                    '  test: {',
                    '    silent: true,',
                    '    maxWorkers: 1,',
                    '    sequence: { sequencer: DurationSequencer },',
                    '    projects: [{',
                    '      test: {',
                    "        name: 'generation',",
                    "        include: ['src/**/*.generation.test.ts'],",
                    '      },',
                    '    }],',
                    '  },',
                    '});',
                    '',
                ].join('\n'),
                'utf8',
            );

            // 7 files so Gen 1 gets Takt 80 alone and Gen 2 gets a multi-file shard
            const probe_files = [
                'takt-output-witness-80.generation.test.ts',
                'probe-b.generation.test.ts',
                'probe-c.generation.test.ts',
                'probe-d.generation.test.ts',
                'probe-e.generation.test.ts',
                'probe-f.generation.test.ts',
                'probe-g.generation.test.ts',
            ];

            for (const file_name of probe_files) {
                fs.writeFileSync(
                    path.join(crafting_dir, file_name),
                    [
                        "import fs from 'node:fs';",
                        "import { expect, it } from 'vitest';",
                        `it('records CORE_BATCH_THREADS for ${file_name}', () => {`,
                        '  const outPath = process.env.PROBE_OUT_FILE!;',
                        '  const record = { file: ' + JSON.stringify(file_name) + ', core_batch_threads: process.env.CORE_BATCH_THREADS ?? null };',
                        "  fs.appendFileSync(outPath, JSON.stringify(record) + '\\n', 'utf8');",
                        '  expect(true).toBe(true);',
                        '});',
                        '',
                    ].join('\n'),
                    'utf8',
                );
            }

            const vitest_bin = path.join(package_root, 'node_modules/vitest/vitest.mjs');
            const cleanBaseEnv = (): NodeJS.ProcessEnv => {
                const env: NodeJS.ProcessEnv = { ...process.env };
                for (const key of Object.keys(env)) {
                    if (
                        key.startsWith('VITEST') ||
                        key === 'CORE_BATCH_THREADS' ||
                        key === 'CI_GENERATION_BATCH_THREADS_PR' ||
                        key === 'GITHUB_EVENT_NAME' ||
                        key === 'FACTORIO_PATH' ||
                        key === 'FACTORIO_HARNESS_SAVE' ||
                        key === 'FACTORIO_DATA_DIR' ||
                        key === 'BELT_CLOCK_REPLAY_DIR'
                    ) {
                        delete env[key];
                    }
                }
                return env;
            };

            const runProbe = (label: string, shard_arg: string, extra_env: NodeJS.ProcessEnv) => {
                const out_file = path.join(probe_dir, `${label}.jsonl`);
                if (fs.existsSync(out_file)) fs.unlinkSync(out_file);
                const run = spawnSync(
                    process.execPath,
                    [vitest_bin, 'run', '--config', config_path, `--shard=${shard_arg}`],
                    {
                        cwd: probe_dir,
                        env: { ...cleanBaseEnv(), ...extra_env, PROBE_OUT_FILE: out_file },
                        encoding: 'utf8',
                        timeout: 45_000,
                    },
                );
                expect(run.status, `${label} failed:\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0);
                const records = fs.readFileSync(out_file, 'utf8')
                    .trim()
                    .split('\n')
                    .filter(Boolean)
                    .map(line => JSON.parse(line) as { file: string; core_batch_threads: string | null });
                return { records, stdout: run.stdout, stderr: run.stderr };
            };

            // 1. Eligible PR run on Gen 1/6 -> Takt 80 alone gets CORE_BATCH_THREADS=4 inside worker
            const eligible = runProbe('pr-gen1', '1/6', {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
            });
            expect(eligible.records).toEqual([
                { file: 'takt-output-witness-80.generation.test.ts', core_batch_threads: '4' },
            ]);
            expect(eligible.stdout).toContain('1 of 7 test files');
            expect(eligible.stdout).toContain('takt-output-witness-80');
            expect(eligible.stdout).toContain('CORE_BATCH_THREADS=4');

            // 2. PR run on Gen 2/6 -> multi-file shard sees CORE_BATCH_THREADS unset
            const other_shard = runProbe('pr-gen2', '2/6', {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
            });
            expect(other_shard.records.length).toBeGreaterThanOrEqual(1);
            expect(other_shard.records.every(r => r.file !== 'takt-output-witness-80.generation.test.ts')).toBe(true);
            expect(other_shard.records.every(r => r.core_batch_threads === null)).toBe(true);
            expect(other_shard.stdout).toContain('CORE_BATCH_THREADS=unset');

            // 3. Non-PR workflow_dispatch on Gen 1/6 -> Takt 80 still runs alone, sees CORE_BATCH_THREADS unset
            const non_pr = runProbe('dispatch-gen1', '1/6', {
                CI_GENERATION_BATCH_THREADS_PR: 'false',
                GITHUB_EVENT_NAME: 'workflow_dispatch',
            });
            expect(non_pr.records).toEqual([
                { file: 'takt-output-witness-80.generation.test.ts', core_batch_threads: null },
            ]);
            expect(non_pr.stdout).toContain('CORE_BATCH_THREADS=unset');

            // 4. Pre-set CORE_BATCH_THREADS=2 on eligible PR Gen 1/6 -> left untouched
            const preset = runProbe('pr-gen1-preset', '1/6', {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
                CORE_BATCH_THREADS: '2',
            });
            expect(preset.records).toEqual([
                { file: 'takt-output-witness-80.generation.test.ts', core_batch_threads: '2' },
            ]);
        } finally {
            fs.rmSync(probe_dir, { recursive: true, force: true });
        }
    });
});

describe('.github/workflows/test.yml generation-shards wiring', () => {
    const workflow_text = fs.readFileSync(test_yml_path, 'utf8');
    const gen_job = jobBody(workflow_text, 'generation-shards');
    const gen_step = stepBody(gen_job, 'Generation tests');
    const upload_step = stepBody(gen_job, 'Generation timing report');

    it('never sets CORE_BATCH_THREADS at workflow, job, or non-generation-shards level', () => {
        expect(gen_job.length).toBeGreaterThan(0);
        expect(gen_step.length).toBeGreaterThan(0);
        expect(workflow_text).not.toContain('CORE_BATCH_THREADS');
    });

    it('gates the batch-thread override on pull_request exclusively in the Generation tests step', () => {
        expect(gen_step).toMatch(/CI_GENERATION_BATCH_THREADS_PR:\s*\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*\}\}/);
        const outside_gen_step = workflow_text.replace(gen_step, '');
        expect(outside_gen_step).not.toContain('CI_GENERATION_BATCH_THREADS_PR');
    });

    it('preserves shard flag, all reporters, output files, and artifact upload', () => {
        expect(gen_step).toContain('--shard=${{ matrix.shard }}/${{ strategy.job-total }}');
        expect(gen_step).toContain('--reporter=default');
        expect(gen_step).toContain('--reporter=json --outputFile.json=.scratch/test-results/generation.json');
        expect(gen_step).toContain('--reporter=junit --outputFile.junit=.scratch/test-results/generation.xml');
        expect(upload_step).toContain('name: generation-test-results-${{ matrix.shard }}');
        expect(upload_step).toContain('path: clock-generator/.scratch/test-results/generation.*');
    });
});
