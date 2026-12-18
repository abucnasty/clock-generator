import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BaseSequencer } from 'vitest/node';
import type { TestSpecification } from 'vitest/node';

/**
 * Seconds each test file took on a CI runner, keyed by path from this package: one file for each project that CI shards
 * (the generation tests and the unit tests)
 */
const durations_files: Record<string, string> = {
    generation: path.join(__dirname, 'generation-durations.json'),
    unit: path.join(__dirname, 'unit-durations.json'),
};

export interface ShardItem {
    key: string;
    seconds: number;
}

/** Exact shard key of the Takt 80 witness generation test reserved on Gen 1 in 6-shard generation runs */
export const TAKT_80_WITNESS_KEY = 'generation:src/crafting/takt-output-witness-80.generation.test.ts';
const TAKT_80_SHARD_COUNT = 6;
const TAKT_80_BATCH_THREADS = 4;
const PR_BATCH_THREADS_ENV = 'CI_GENERATION_BATCH_THREADS_PR';

/** Test files a CI shard runs at once: its runner has 4 vCPUs and vitest.config.ts runs one fewer files at once */
export const WORKERS = 3;

/**
 * How long a shard takes, in the units of its files' seconds: its files run WORKERS at a time, and the one that starts
 * last or is the longest runs on after the rest. Fitted to the 24 shards of three CI runs (the step took 0.76 of
 * sum/3 + 0.75 of the longest file, plus 3 s, to within 40 s; time per file is a contended figure, which is why 0.76).
 */
export function estimatedSeconds(shard: readonly ShardItem[], workers = WORKERS): number {
    return shard.reduce((sum, item) => sum + item.seconds, 0) / workers + 0.75 * Math.max(0, ...shard.map(item => item.seconds));
}

/**
 * Splits items into `count` shards, longest first onto the shard that is then estimated to finish first (ties go to the
 * shard with the least total). The result depends on the items only (not on their order), so every shard job computes the
 * same split.
 */
export function assignShards(items: readonly ShardItem[], count: number, workers = WORKERS): ShardItem[][] {
    const shards: ShardItem[][] = Array.from({ length: count }, () => []);
    const ordered = [...items].sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const item of ordered) {
        let best = 0;
        let best_cost = Infinity;
        let best_total = Infinity;
        shards.forEach((shard, index) => {
            const cost = estimatedSeconds([...shard, item], workers);
            const total = shard.reduce((sum, it) => sum + it.seconds, 0);
            if (cost < best_cost - 1e-9 || (Math.abs(cost - best_cost) <= 1e-9 && total < best_total)) {
                best = index;
                best_cost = cost;
                best_total = total;
            }
        });
        shards[best].push(item);
    }
    return shards;
}

/**
 * Plans shard assignments for `items` across `count` shards. For a 6-shard generation-only run that contains
 * `TAKT_80_WITNESS_KEY`, Gen 1 is reserved solely for that file and the remaining files are balanced across Gen 2–6
 * with `assignShards(rest, 5)`. Placement depends only on items, projects, and shard count. Throws on duplicate keys.
 */
export function planShards(
    items: readonly ShardItem[],
    count: number,
    projects: ReadonlySet<string> = new Set(items.map(item => (item.key.includes(':') ? item.key.slice(0, item.key.indexOf(':')) : ''))),
    workers = WORKERS,
): ShardItem[][] {
    const seen = new Set<string>();
    for (const item of items) {
        if (seen.has(item.key)) {
            throw new Error(`Duplicate shard key: ${item.key}`);
        }
        seen.add(item.key);
    }

    if (count === TAKT_80_SHARD_COUNT && projects.size === 1 && projects.has('generation')) {
        const takt = items.find(item => item.key === TAKT_80_WITNESS_KEY);
        if (takt) {
            const rest = items.filter(item => item.key !== TAKT_80_WITNESS_KEY);
            return [[takt], ...assignShards(rest, count - 1, workers)];
        }
    }

    return assignShards(items, count, workers);
}

export interface BatchThreadsContext {
    selected: readonly ShardItem[];
    env?: NodeJS.ProcessEnv;
    available_parallelism?: number;
}

export interface BatchThreadsDecision {
    override: string | undefined;
    effective: string | undefined;
    log_label: string;
}

/**
 * Decides whether `CORE_BATCH_THREADS` should be set for the selected shard before worker startup.
 * Sets `4` only when the shard is solely `TAKT_80_WITNESS_KEY`, the PR `Generation tests` gate is active,
 * at least 4 usable CPUs are available, and `CORE_BATCH_THREADS` is not already set.
 */
export function resolveCoreBatchThreads({
    selected,
    env = process.env,
    available_parallelism = os.availableParallelism(),
}: BatchThreadsContext): BatchThreadsDecision {
    if (env.CORE_BATCH_THREADS !== undefined) {
        return {
            override: undefined,
            effective: env.CORE_BATCH_THREADS,
            log_label: `CORE_BATCH_THREADS=${env.CORE_BATCH_THREADS} (preset)`,
        };
    }

    const is_pr_generation = env[PR_BATCH_THREADS_ENV] === 'true' && env.GITHUB_EVENT_NAME === 'pull_request';
    const is_takt_singleton = selected.length === 1 && selected[0].key === TAKT_80_WITNESS_KEY;
    if (is_pr_generation && is_takt_singleton && available_parallelism >= TAKT_80_BATCH_THREADS) {
        const value = String(TAKT_80_BATCH_THREADS);
        return {
            override: value,
            effective: value,
            log_label: `CORE_BATCH_THREADS=${value}`,
        };
    }

    return {
        override: undefined,
        effective: undefined,
        log_label: 'CORE_BATCH_THREADS=unset (default)',
    };
}

/** Applies `resolveCoreBatchThreads` to `env` before worker startup, returning the decision for logging. */
export function applyCoreBatchThreads(
    selected: readonly ShardItem[],
    env: NodeJS.ProcessEnv = process.env,
    available_parallelism = os.availableParallelism(),
): BatchThreadsDecision {
    const decision = resolveCoreBatchThreads({ selected, env, available_parallelism });
    if (decision.override !== undefined) {
        env.CORE_BATCH_THREADS = decision.override;
    }
    return decision;
}

/** The measured seconds of the known keys; a key that is not known (a new or renamed file) counts as the median */
export function secondsOf(keys: readonly string[], known: Readonly<Record<string, number>>): Map<string, number> {
    const measured = Object.values(known).sort((a, b) => a - b);
    const median = measured.length > 0 ? measured[Math.floor(measured.length / 2)] : 1;
    return new Map(keys.map(key => [key, known[key] ?? median]));
}

/**
 * Vitest's `--shard` gives each shard files by the hash of their paths, so one shard can get the two slowest files and the
 * job's wall time is that shard's. This sequencer deals the files out by their measured duration (estimatedSeconds) instead (the sorting
 * inside a shard is vitest's own). Every shard job sees the same list of files, so the shards are disjoint and together
 * hold all of them: a file that is not in the durations file still runs, in the shard its estimated time puts it in.
 * Refresh the durations with scripts/ci/update-generation-durations.js.
 */
export default class DurationSequencer extends BaseSequencer {
    override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
        const { index, count } = this.ctx.config.shard!;
        const root = this.ctx.config.root;
        const pathOf = (spec: TestSpecification) => path.relative(root, spec.moduleId).split(path.sep).join('/');
        // a file can run in two projects (a replay runs in `unit` and in `core-replay`): the key is the project and the path
        const keyOf = (spec: TestSpecification) => `${spec.project.name}:${pathOf(spec)}`;
        // the durations of the projects whose files are dealt out: the median of one project must not stand in for another's
        const projects = new Set(files.map(spec => spec.project.name));
        const by_path: Record<string, number> = Object.assign({}, ...[...projects].map(name =>
            durations_files[name] ? JSON.parse(fs.readFileSync(durations_files[name], 'utf8')) : {}));
        const by_key = new Map(files.map(spec => [keyOf(spec), spec]));
        // the durations files are keyed by path: a file's seconds are its path's, in each project it runs in
        const path_seconds = secondsOf([...new Set(files.map(pathOf))], by_path);
        const seconds = new Map(files.map(spec => [keyOf(spec), path_seconds.get(pathOf(spec))!]));
        const shards = planShards([...by_key.keys()].map(key => ({ key, seconds: seconds.get(key)! })), count, projects);
        const dealt = shards.reduce((n, shard) => n + shard.length, 0);
        if (by_key.size !== files.length || dealt !== files.length) {
            throw new Error(`The shards hold ${dealt} test files of ${files.length} (${by_key.size} distinct): none may be missed or run twice`);
        }
        const mine = shards[index - 1];
        const batch_threads = applyCoreBatchThreads(mine);
        const unknown = [...by_key.keys()].filter(key => by_path[pathOf(by_key.get(key)!)] === undefined);
        const selected_label = mine.length === 1 ? ` (${pathOf(by_key.get(mine[0].key)!)})` : '';
        console.log(`Shard ${index} of ${count}: ${mine.length} of ${files.length} test files${selected_label}, about ${Math.round(estimatedSeconds(mine))} s of tests (the slowest shard: `
            + `${Math.round(Math.max(...shards.map(shard => estimatedSeconds(shard))))} s); ${batch_threads.log_label}`
            + (unknown.length > 0 ? `; not in ci/generation-durations.json, counted as the median: ${unknown.join(', ')}` : ''));
        return mine.map(item => by_key.get(item.key)!);
    }
}
