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

const packageRoot = path.resolve(__dirname, '../..');
const repoRoot = path.resolve(packageRoot, '..');
const durationsPath = path.join(packageRoot, 'ci/generation-durations.json');
const testYmlPath = path.join(repoRoot, '.github/workflows/test.yml');

const TAKT_80_PATH = 'src/crafting/takt-output-witness-80.generation.test.ts';
const TAKT_80_KEY = TAKT_80_WITNESS_KEY;

/**
 * Discovers generation test files independently, matching `vitest.config.ts`:
 * `include: ['src/**\/*.generation.test.ts']`, excluding `dist/*`, `.scratch/**`,
 * `**\/*.game.test.ts`, `node_modules/**`, and `.git/**`.
 */
function discoverGenerationFiles(root: string): string[] {
    const srcDir = path.join(root, 'src');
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
    walk(srcDir);
    return found.sort();
}

function makeSpec(relPath: string, projectName = 'generation', root = packageRoot): TestSpecification {
    return {
        moduleId: path.join(root, relPath),
        project: { name: projectName },
    } as unknown as TestSpecification;
}

function specKey(spec: TestSpecification, root = packageRoot): string {
    return `${spec.project.name}:${path.relative(root, spec.moduleId).split(path.sep).join('/')}`;
}

async function runAllShards(specs: TestSpecification[], count: number, root = packageRoot): Promise<TestSpecification[][]> {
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
function stepBody(jobText: string, name: string): string {
    const lines = jobText.split('\n');
    const start = lines.findIndex(line => line.trim() === `- name: ${name}`);
    if (start < 0) return '';
    const next = lines.findIndex((line, index) => index > start && /^ {6}-\s/.test(line));
    return lines.slice(start, next < 0 ? undefined : next).join('\n');
}

function mockGenerationDurations(durations: Record<string, number>): void {
    const realReadFileSync = fs.readFileSync;
    const serialized = JSON.stringify(durations);
    vi.spyOn(fs, 'readFileSync').mockImplementation(((filePath: fs.PathOrFileDescriptor, options?: unknown) => {
        if (typeof filePath === 'string' && path.resolve(filePath) === path.resolve(durationsPath)) {
            return serialized;
        }
        return realReadFileSync(filePath, options as never);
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
    const realDurations: Record<string, number> = JSON.parse(fs.readFileSync(durationsPath, 'utf8'));
    const discoveredPaths = discoverGenerationFiles(packageRoot);
    const discoveredSpecs = discoveredPaths.map(relPath => makeSpec(relPath, 'generation'));

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function expectedRestShards(paths: readonly string[], durations: Readonly<Record<string, number>>): string[][] {
        const byPath = secondsOf(paths, durations);
        const rest: ShardItem[] = paths
            .filter(relPath => relPath !== TAKT_80_PATH)
            .map(relPath => ({ key: `generation:${relPath}`, seconds: byPath.get(relPath)! }));
        return assignShards(rest, 5).map(shard => shard.map(item => item.key));
    }

    it('places Takt 80 alone on Gen 1 and balances the rest across Gen 2–6 with full 1-to-1 coverage', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        expect(discoveredPaths.length).toBeGreaterThan(0);
        expect(discoveredPaths).toContain(TAKT_80_PATH);

        const shards = await runAllShards(discoveredSpecs, 6);
        const shardKeys = shards.map(shard => shard.map(spec => specKey(spec)));

        // Compare sorted concatenated project:path keys, preserving duplicates
        const allAssigned = shardKeys.flat().sort();
        const expectedAll = discoveredPaths.map(relPath => `generation:${relPath}`).sort();
        expect(allAssigned).toEqual(expectedAll);

        expect(shardKeys[0]).toEqual([TAKT_80_KEY]);
        expect(shardKeys.slice(1)).toEqual(expectedRestShards(discoveredPaths, realDurations));

        // Matches the shared planner directly
        const byPath = secondsOf(discoveredPaths, realDurations);
        const planned = planShards(
            discoveredPaths.map(relPath => ({ key: `generation:${relPath}`, seconds: byPath.get(relPath)! })),
            6,
            new Set(['generation']),
        );
        expect(planned.map(shard => shard.map(item => item.key))).toEqual(shardKeys);
    });

    it('produces identical shards when input order is reversed', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const forward = (await runAllShards(discoveredSpecs, 6)).map(shard => shard.map(spec => specKey(spec)));
        const reversed = (await runAllShards([...discoveredSpecs].reverse(), 6)).map(shard => shard.map(spec => specKey(spec)));
        expect(reversed).toEqual(forward);
    });

    it('keeps Takt 80 alone on Gen 1 when repriced to 746.1 s in memory', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const repriced = { ...realDurations, [TAKT_80_PATH]: 746.1 };
        mockGenerationDurations(repriced);

        const shards = await runAllShards(discoveredSpecs, 6);
        const shardKeys = shards.map(shard => shard.map(spec => specKey(spec)));

        expect(shardKeys.flat().sort()).toEqual(discoveredPaths.map(relPath => `generation:${relPath}`).sort());
        expect(shardKeys[0]).toEqual([TAKT_80_KEY]);
        expect(shardKeys.slice(1)).toEqual(expectedRestShards(discoveredPaths, repriced));
    });

    it('keeps Takt 80 alone on Gen 1 when omitted from the durations map (median pricing)', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const withoutTakt = { ...realDurations };
        delete withoutTakt[TAKT_80_PATH];
        mockGenerationDurations(withoutTakt);

        const shards = await runAllShards(discoveredSpecs, 6);
        const shardKeys = shards.map(shard => shard.map(spec => specKey(spec)));

        expect(shardKeys.flat().sort()).toEqual(discoveredPaths.map(relPath => `generation:${relPath}`).sort());
        expect(shardKeys[0]).toEqual([TAKT_80_KEY]);
        expect(shardKeys.slice(1)).toEqual(expectedRestShards(discoveredPaths, withoutTakt));
    });

    it('places an unpriced new file once in Gen 2–6 at the full-table median while keeping Gen 1 solely Takt 80', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const newPath = 'src/crafting/unpriced-synthetic-file.generation.test.ts';
        const newKey = `generation:${newPath}`;
        const extendedPaths = [...discoveredPaths, newPath];
        const extendedSpecs = extendedPaths.map(relPath => makeSpec(relPath, 'generation'));

        const shards = await runAllShards(extendedSpecs, 6);
        const shardKeys = shards.map(shard => shard.map(spec => specKey(spec)));

        expect(shardKeys.flat().sort()).toEqual(extendedPaths.map(relPath => `generation:${relPath}`).sort());
        expect(shardKeys[0]).toEqual([TAKT_80_KEY]);
        expect(shardKeys.slice(1)).toEqual(expectedRestShards(extendedPaths, realDurations));
        const occurrences = shardKeys.slice(1).flat().filter(key => key === newKey);
        expect(occurrences).toEqual([newKey]);
    });

    it('throws on duplicate keys (including a duplicate Takt 80 key) rather than dropping a file', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const dupOrdinary = [...discoveredSpecs, makeSpec(discoveredPaths[0], 'generation')];
        await expect(runAllShards(dupOrdinary, 6)).rejects.toThrow();

        const dupTakt = [...discoveredSpecs, makeSpec(TAKT_80_PATH, 'generation')];
        await expect(runAllShards(dupTakt, 6)).rejects.toThrow();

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
        const savedEvent = process.env.GITHUB_EVENT_NAME;
        const savedGate = process.env.CI_GENERATION_BATCH_THREADS_PR;
        const savedThreads = process.env.CORE_BATCH_THREADS;
        try {
            const runs: string[][][] = [];
            for (const envCase of [
                { GITHUB_EVENT_NAME: 'pull_request', CI_GENERATION_BATCH_THREADS_PR: 'true', CORE_BATCH_THREADS: undefined },
                { GITHUB_EVENT_NAME: 'workflow_dispatch', CI_GENERATION_BATCH_THREADS_PR: 'false', CORE_BATCH_THREADS: undefined },
                { GITHUB_EVENT_NAME: 'push', CI_GENERATION_BATCH_THREADS_PR: 'false', CORE_BATCH_THREADS: '1' },
            ]) {
                if (envCase.GITHUB_EVENT_NAME === undefined) delete process.env.GITHUB_EVENT_NAME;
                else process.env.GITHUB_EVENT_NAME = envCase.GITHUB_EVENT_NAME;
                if (envCase.CI_GENERATION_BATCH_THREADS_PR === undefined) delete process.env.CI_GENERATION_BATCH_THREADS_PR;
                else process.env.CI_GENERATION_BATCH_THREADS_PR = envCase.CI_GENERATION_BATCH_THREADS_PR;
                if (envCase.CORE_BATCH_THREADS === undefined) delete process.env.CORE_BATCH_THREADS;
                else process.env.CORE_BATCH_THREADS = envCase.CORE_BATCH_THREADS;

                const shards = await runAllShards(discoveredSpecs, 6);
                runs.push(shards.map(shard => shard.map(spec => specKey(spec))));
            }
            expect(runs[1]).toEqual(runs[0]);
            expect(runs[2]).toEqual(runs[0]);
        } finally {
            if (savedEvent === undefined) delete process.env.GITHUB_EVENT_NAME;
            else process.env.GITHUB_EVENT_NAME = savedEvent;
            if (savedGate === undefined) delete process.env.CI_GENERATION_BATCH_THREADS_PR;
            else process.env.CI_GENERATION_BATCH_THREADS_PR = savedGate;
            if (savedThreads === undefined) delete process.env.CORE_BATCH_THREADS;
            else process.env.CORE_BATCH_THREADS = savedThreads;
        }
    });

    it('falls back to ordinary assignShards when Takt 80 is absent from a 6-shard generation run', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const withoutTaktPaths = discoveredPaths.filter(relPath => relPath !== TAKT_80_PATH);
        const withoutTaktSpecs = withoutTaktPaths.map(relPath => makeSpec(relPath, 'generation'));

        const shards = await runAllShards(withoutTaktSpecs, 6);
        const shardKeys = shards.map(shard => shard.map(spec => specKey(spec)));

        const byPath = secondsOf(withoutTaktPaths, realDurations);
        const expected = assignShards(
            withoutTaktPaths.map(relPath => ({ key: `generation:${relPath}`, seconds: byPath.get(relPath)! })),
            6,
        ).map(shard => shard.map(item => item.key));
        expect(shardKeys).toEqual(expected);
    });

    it('preserves existing assignShards split for unit, core-replay, mixed-project runs, and shard counts !== 6', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});

        // Different shard counts for generation (e.g. 4, 5, 7) with repriced Takt 80 at 746.1 s
        const repriced = { ...realDurations, [TAKT_80_PATH]: 746.1 };
        mockGenerationDurations(repriced);
        for (const count of [4, 5, 7]) {
            const shards = await runAllShards(discoveredSpecs, count);
            const shardKeys = shards.map(shard => shard.map(spec => specKey(spec)));
            const byPath = secondsOf(discoveredPaths, repriced);
            const expected = assignShards(
                discoveredPaths.map(relPath => ({ key: `generation:${relPath}`, seconds: byPath.get(relPath)! })),
                count,
            ).map(shard => shard.map(item => item.key));
            expect(shardKeys, `count=${count}`).toEqual(expected);
        }

        // Mixed-project run (generation + unit) with count = 6
        const mixedSpecs = [
            makeSpec(TAKT_80_PATH, 'generation'),
            makeSpec('src/crafting/proof-continuation.generation.test.ts', 'generation'),
            makeSpec('src/crafting/tighten-worker-parity.generation.test.ts', 'generation'),
            makeSpec('src/crafting/agricultural-science-loop-windows-ranking.generation.test.ts', 'generation'),
            makeSpec('src/crafting/filled-start-search.generation.test.ts', 'generation'),
            makeSpec('tests/ci/duration-sequencer.test.ts', 'unit'),
        ];
        const mixedShards = await runAllShards(mixedSpecs, 6);
        const mixedKeys = mixedShards.map(shard => shard.map(spec => specKey(spec)));
        const unitDurations: Record<string, number> = JSON.parse(
            fs.readFileSync(path.join(packageRoot, 'ci/unit-durations.json'), 'utf8'),
        );
        const combinedByPath = { ...repriced, ...unitDurations };
        const mixedRelPaths = [...new Set(mixedSpecs.map(s => path.relative(packageRoot, s.moduleId).split(path.sep).join('/')))];
        const mixedSeconds = secondsOf(mixedRelPaths, combinedByPath);
        const expectedMixed = assignShards(
            mixedSpecs.map(s => {
                const rel = path.relative(packageRoot, s.moduleId).split(path.sep).join('/');
                return { key: `${s.project.name}:${rel}`, seconds: mixedSeconds.get(rel)! };
            }),
            6,
        ).map(shard => shard.map(item => item.key));
        expect(mixedKeys).toEqual(expectedMixed);

        // Ordinary unit + core-replay run (count = 4)
        const unitSpecs = [
            makeSpec('tests/ci/duration-sequencer.test.ts', 'unit'),
            makeSpec('src/crafting/clock-controls.test.ts', 'unit'),
            makeSpec('tests/core/replay-a.test.ts', 'core-replay'),
            makeSpec('tests/core/replay-b.test.ts', 'core-replay'),
            makeSpec('src/crafting/clock-controls.test.ts', 'core-replay'),
        ];
        const unitShards = await runAllShards(unitSpecs, 4);
        const unitKeys = unitShards.map(shard => shard.map(spec => specKey(spec)));
        const unitRelPaths = [...new Set(unitSpecs.map(s => path.relative(packageRoot, s.moduleId).split(path.sep).join('/')))];
        const unitSecs = secondsOf(unitRelPaths, unitDurations);
        const expectedUnit = assignShards(
            unitSpecs.map(s => {
                const rel = path.relative(packageRoot, s.moduleId).split(path.sep).join('/');
                return { key: `${s.project.name}:${rel}`, seconds: unitSecs.get(rel)! };
            }),
            4,
        ).map(shard => shard.map(item => item.key));
        expect(unitKeys).toEqual(expectedUnit);
    });
});

describe('CORE_BATCH_THREADS selection and worker propagation', () => {
    const taktItem: ShardItem = { key: TAKT_80_KEY, seconds: 998.2 };
    const otherItem: ShardItem = { key: 'generation:src/crafting/proof-continuation.generation.test.ts', seconds: 494.8 };

    it('sets CORE_BATCH_THREADS=4 only for the Takt 80 singleton on a PR run with >= 4 usable CPUs', () => {
        const env: NodeJS.ProcessEnv = {
            CI_GENERATION_BATCH_THREADS_PR: 'true',
            GITHUB_EVENT_NAME: 'pull_request',
        };
        const decision: BatchThreadsDecision = applyCoreBatchThreads([taktItem], env, 4);
        expect(decision.override).toBe('4');
        expect(decision.effective).toBe('4');
        expect(decision.logLabel).toContain('CORE_BATCH_THREADS=4');
        expect(env.CORE_BATCH_THREADS).toBe('4');

        // Also eligible at higher CPU counts
        const ctx16: BatchThreadsContext = {
            selected: [taktItem],
            env: {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
            },
            availableParallelism: 16,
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
            const decision = applyCoreBatchThreads([taktItem], env, 4);
            expect(decision.override).toBeUndefined();
            expect(decision.effective).toBe(preset);
            expect(env.CORE_BATCH_THREADS).toBe(preset);
        }
    });

    it('leaves CORE_BATCH_THREADS unset for mixed assignments, other singletons, missing target, < 4 CPUs, and non-PR events', () => {
        const cases: Array<{ name: string; selected: ShardItem[]; env: NodeJS.ProcessEnv; cpus: number }> = [
            {
                name: 'mixed assignment containing Takt 80',
                selected: [taktItem, otherItem],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 4,
            },
            {
                name: 'another singleton',
                selected: [otherItem],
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
                selected: [taktItem],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 3,
            },
            {
                name: 'fewer than 4 CPUs (1)',
                selected: [taktItem],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 1,
            },
            {
                name: 'workflow_dispatch event (gate false)',
                selected: [taktItem],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'false', GITHUB_EVENT_NAME: 'workflow_dispatch' },
                cpus: 4,
            },
            {
                name: 'workflow_dispatch event (even if gate true)',
                selected: [taktItem],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch' },
                cpus: 4,
            },
            {
                name: 'push event (gate false)',
                selected: [taktItem],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'false', GITHUB_EVENT_NAME: 'push' },
                cpus: 4,
            },
            {
                name: 'push event (even if gate true)',
                selected: [taktItem],
                env: { CI_GENERATION_BATCH_THREADS_PR: 'true', GITHUB_EVENT_NAME: 'push' },
                cpus: 4,
            },
            {
                name: 'pull_request without step gate',
                selected: [taktItem],
                env: { GITHUB_EVENT_NAME: 'pull_request' },
                cpus: 4,
            },
            {
                name: 'clean local environment',
                selected: [taktItem],
                env: {},
                cpus: 4,
            },
        ];

        for (const testCase of cases) {
            const env: NodeJS.ProcessEnv = { ...testCase.env };
            const decision = applyCoreBatchThreads(testCase.selected, env, testCase.cpus);
            expect(decision.override, testCase.name).toBeUndefined();
            expect(decision.effective, testCase.name).toBeUndefined();
            expect(env.CORE_BATCH_THREADS, testCase.name).toBeUndefined();
        }
    });

    it('propagates CORE_BATCH_THREADS=4 into a real spawned Vitest worker only when eligible', () => {
        expect(os.availableParallelism()).toBeGreaterThanOrEqual(4);

        const scratchBase = path.join(packageRoot, '.scratch');
        fs.mkdirSync(scratchBase, { recursive: true });
        const probeDir = fs.mkdtempSync(path.join(scratchBase, 'duration-sequencer-probe-'));

        try {
            const craftingDir = path.join(probeDir, 'src/crafting');
            fs.mkdirSync(craftingDir, { recursive: true });

            const sequencerImportPath = path.relative(probeDir, path.join(packageRoot, 'ci/duration-sequencer')).split(path.sep).join('/');
            const configPath = path.join(probeDir, 'vitest.probe.config.ts');
            fs.writeFileSync(
                configPath,
                [
                    "import { defineConfig } from 'vitest/config';",
                    `import DurationSequencer from '${sequencerImportPath}';`,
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
            const probeFiles = [
                'takt-output-witness-80.generation.test.ts',
                'probe-b.generation.test.ts',
                'probe-c.generation.test.ts',
                'probe-d.generation.test.ts',
                'probe-e.generation.test.ts',
                'probe-f.generation.test.ts',
                'probe-g.generation.test.ts',
            ];

            for (const fileName of probeFiles) {
                fs.writeFileSync(
                    path.join(craftingDir, fileName),
                    [
                        "import fs from 'node:fs';",
                        "import { expect, it } from 'vitest';",
                        `it('records CORE_BATCH_THREADS for ${fileName}', () => {`,
                        '  const outPath = process.env.PROBE_OUT_FILE!;',
                        '  const record = { file: ' + JSON.stringify(fileName) + ', coreBatchThreads: process.env.CORE_BATCH_THREADS ?? null };',
                        "  fs.appendFileSync(outPath, JSON.stringify(record) + '\\n', 'utf8');",
                        '  expect(true).toBe(true);',
                        '});',
                        '',
                    ].join('\n'),
                    'utf8',
                );
            }

            const vitestBin = path.join(packageRoot, 'node_modules/vitest/vitest.mjs');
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

            const runProbe = (label: string, shardArg: string, extraEnv: NodeJS.ProcessEnv) => {
                const outFile = path.join(probeDir, `${label}.jsonl`);
                if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
                const run = spawnSync(
                    process.execPath,
                    [vitestBin, 'run', '--config', configPath, `--shard=${shardArg}`],
                    {
                        cwd: probeDir,
                        env: { ...cleanBaseEnv(), ...extraEnv, PROBE_OUT_FILE: outFile },
                        encoding: 'utf8',
                        timeout: 45_000,
                    },
                );
                expect(run.status, `${label} failed:\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0);
                const records = fs.readFileSync(outFile, 'utf8')
                    .trim()
                    .split('\n')
                    .filter(Boolean)
                    .map(line => JSON.parse(line) as { file: string; coreBatchThreads: string | null });
                return { records, stdout: run.stdout, stderr: run.stderr };
            };

            // 1. Eligible PR run on Gen 1/6 -> Takt 80 alone gets CORE_BATCH_THREADS=4 inside worker
            const eligible = runProbe('pr-gen1', '1/6', {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
            });
            expect(eligible.records).toEqual([
                { file: 'takt-output-witness-80.generation.test.ts', coreBatchThreads: '4' },
            ]);
            expect(eligible.stdout).toContain('1 of 7 test files');
            expect(eligible.stdout).toContain('takt-output-witness-80');
            expect(eligible.stdout).toContain('CORE_BATCH_THREADS=4');

            // 2. PR run on Gen 2/6 -> multi-file shard sees CORE_BATCH_THREADS unset
            const otherShard = runProbe('pr-gen2', '2/6', {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
            });
            expect(otherShard.records.length).toBeGreaterThanOrEqual(1);
            expect(otherShard.records.every(r => r.file !== 'takt-output-witness-80.generation.test.ts')).toBe(true);
            expect(otherShard.records.every(r => r.coreBatchThreads === null)).toBe(true);
            expect(otherShard.stdout).toContain('CORE_BATCH_THREADS=unset');

            // 3. Non-PR workflow_dispatch on Gen 1/6 -> Takt 80 still runs alone, sees CORE_BATCH_THREADS unset
            const nonPr = runProbe('dispatch-gen1', '1/6', {
                CI_GENERATION_BATCH_THREADS_PR: 'false',
                GITHUB_EVENT_NAME: 'workflow_dispatch',
            });
            expect(nonPr.records).toEqual([
                { file: 'takt-output-witness-80.generation.test.ts', coreBatchThreads: null },
            ]);
            expect(nonPr.stdout).toContain('CORE_BATCH_THREADS=unset');

            // 4. Pre-set CORE_BATCH_THREADS=2 on eligible PR Gen 1/6 -> left untouched
            const preset = runProbe('pr-gen1-preset', '1/6', {
                CI_GENERATION_BATCH_THREADS_PR: 'true',
                GITHUB_EVENT_NAME: 'pull_request',
                CORE_BATCH_THREADS: '2',
            });
            expect(preset.records).toEqual([
                { file: 'takt-output-witness-80.generation.test.ts', coreBatchThreads: '2' },
            ]);
        } finally {
            fs.rmSync(probeDir, { recursive: true, force: true });
        }
    });
});

describe('.github/workflows/test.yml generation-shards wiring', () => {
    const workflowText = fs.readFileSync(testYmlPath, 'utf8');
    const genJob = jobBody(workflowText, 'generation-shards');
    const genStep = stepBody(genJob, 'Generation tests');
    const uploadStep = stepBody(genJob, 'Generation timing report');

    it('never sets CORE_BATCH_THREADS at workflow, job, or non-generation-shards level', () => {
        expect(genJob.length).toBeGreaterThan(0);
        expect(genStep.length).toBeGreaterThan(0);
        expect(workflowText).not.toContain('CORE_BATCH_THREADS');
    });

    it('gates the batch-thread override on pull_request exclusively in the Generation tests step', () => {
        expect(genStep).toMatch(/CI_GENERATION_BATCH_THREADS_PR:\s*\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*\}\}/);
        const outsideGenStep = workflowText.replace(genStep, '');
        expect(outsideGenStep).not.toContain('CI_GENERATION_BATCH_THREADS_PR');
    });

    it('preserves shard flag, all reporters, output files, and artifact upload', () => {
        expect(genStep).toContain('--shard=${{ matrix.shard }}/${{ strategy.job-total }}');
        expect(genStep).toContain('--reporter=default');
        expect(genStep).toContain('--reporter=json --outputFile.json=.scratch/test-results/generation.json');
        expect(genStep).toContain('--reporter=junit --outputFile.junit=.scratch/test-results/generation.xml');
        expect(uploadStep).toContain('name: generation-test-results-${{ matrix.shard }}');
        expect(uploadStep).toContain('path: clock-generator/.scratch/test-results/generation.*');
    });
});
