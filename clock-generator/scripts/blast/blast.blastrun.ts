// The blast radius: generate every sample config as it is (its belts moving or backed up as the config says; nothing makes
// a copy with the other supply) and, when BLAST_GROUPS asks for them, every pickup, over-hood, front and blocked-output fixture, every fluid build (the fluid group),
// every container config and every variant (a sample with the options a test or a game recording sets: belts backed up,
// an ingredient left out of the window cycle) (the record, clock-generator/record/, holds one file for each), and hash every alternative's
// exported clock (the way the controls files of the game tests pin one)
// (clock_sha256: sha256 of its identity, clockIdentity of subtick ?? result: the blueprint without its text or metadata,
// and the schedule; text_sha256: sha256 of {blueprint, schedule} with the text, which moves with any description;
// results_sha256 and results: the digest of what the clock hash leaves out, see blast.digest.ts). Run by
// scripts/blast/blast.sh, which installs it into the worktree's tests/game/builds/.scratch/ (gitignored), where its
// imports resolve, with vitest.scratch-dist.config.ts (the engine from dist/); it is not run from scripts/.
// Every job file also holds `properties` (tests/game/builds/record-properties.ts) and `checks` (tests/game/builds/record-job-checks.ts): what the two
// modules found on the result the job generated.
// Env: BLAST_OUT (folder; one JSON per job, and _jobs.json, the job list with each config's sha256), BLAST_CLAIMS
// (folder shared by parallel processes, default <BLAST_OUT>/.claims: a job is claimed by creating <claims>/<job>),
// BLAST_MODE (generate, the default, or jobs: write _jobs.json only), BLAST_ONLY (comma list of job names),
// BLAST_GROUPS (default config,fluid; also pickup,overhood,front,blocked,containers,variants), BLAST_SKIP (comma list of
// jobs to leave out; none by default), BLAST_FUNCTIONS (1: record the functions each job runs; off by default; see below), BLAST_ONE (1:
// the process runs the first job nobody has claimed and stops, and leaves <BLAST_OUT>/.drained when none is left: blast.sh
// starts a process for every job, so that no job meets what an earlier one left in the engine's memory, a memo for one),
// BLAST_LEDGER (a file: the process appends `<job> <pid>` for each job it claims; blast.sh's claims check reads it),
// BLAST_ORDER (a file of seconds by job that orders the jobs before ci/record-durations.json does; see measuredSeconds),
// CLOCK_STAGES, CLOCK_COVERAGE and CLOCK_STAGED_POLICY (set by blast.sh --stages and --coverage, never by the caller: the staged generation,
// `generateStaged` in src/crafting/staged.ts, with every per-job option; the job file keeps the legacy fields under their keys and adds `staged`,
// the manifest and the tick ledger by layer and pass, and with exhaustive the waits and the comparison of picks; with BLAST_LOG the maker log also holds the staged events, the pool among them. key.py keys
// all three, so a staged run never shares a cache entry with a default one),
// CLOCK_EXPLORE (1: generate with `explore_strategies`, the explore mode; every job file then also holds `explored`, see below; key.py
// keys it, so the run has an entry of its own and never mixes with the normal ones),
// BLAST_LOG (1: also write the maker log of each job to <BLAST_OUT>/maker-log/<job>.jsonl, see MAKER-LOG.md; it changes no job file, so it is not keyed),
// BLAST_REPEAT_CHECK (1, with BLAST_LOG: the log also holds the repeat check of each listed clock; it changes no job file, so it is not keyed),
// BLAST_OVERRIDES (a JSON object merged into each config's `overrides` before it is generated: the side of a flag pair that is on, e.g.
// {"judged_start":"backpressure"}; it is not in the job list's config hashes, and not keyed, so a run with it is never stored: use --no-store),
// BLAST_FILL_LOG (a folder: one JSON line a run that asked for the fill of the backpressure start, with the job's key, written to
// <folder>/<pid>.jsonl; none in a worktree from before the fill),
// BLAST_DUMP (a folder: the whole result the entry returned for each job, as canonical JSON compressed with zstd, <folder>/<job>.result.json.zst,
// for a comparison of two runs by value; with CLOCK_STAGES also the staged parts, <folder>/<job>.staged.json.zst: the manifest, the tick ledger,
// the pool without its clocks and the pool key of each listed clock's result; it changes no job file, so it is not keyed; see dumpOf).
//
// With CLOCK_EXPLORE=1 every job file also holds `explored`: the clock the shipped strategies selected and the best clock of the explored
// strategies, each with its strategy, verdict and wake-ups a minute, whether the best beats the selected one by the ranking, and every explored
// clock (explore.py lists them). The job files of a normal run have no such field.
//
// With BLAST_FUNCTIONS=1, in generate mode every job also leaves <BLAST_OUT>/.functions/<job>.json: the byte ranges of the functions of the engine's
// build (dist/) that ran during the job, and the files of dist/ loaded so far in this process (V8 binary precise coverage,
// stopped and started again around every job, so that a job's record holds what it ran and not what an earlier job did),
// and <BLAST_OUT>/.functions/.startup.json: what ran before the first job (blast.recorder.ts starts the coverage before
// the engine loads), which every job counts as its own. scripts/blast/functions.js turns these into the job's footprint;
// blast.sh uses footprints to rerun only the jobs a change reaches.
import fs from 'fs'; import path from 'path'; import type { Profiler } from 'node:inspector';
import { createHash } from 'crypto';
import { zstdCompressSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { generateClockAlternatives } from '../../../../src/crafting/alternatives';
import type { GenerateClockOptions } from '../../../../src/crafting/plan/unclocked-run-types';
import { encodeBlueprintFile } from '../../../../src/blueprints/serde';
import { clockIdentity } from '../../../../src/crafting/clock-identity';
import * as playerDescription from '../../../../src/blueprints/components/player-description';
import { loadConfigFromFile } from '../../../../src/config/loader';
import * as configPaths from '../../../../src/config/config-paths';
import { pickupClockConfig, pickupClockSpeedCases } from '../pickup-clock-speed-coverage';
import { overHoodClockCases, overHoodClockConfig } from '../over-hood-clock-fixtures';
import { digestAlternative, digestJob, type ExpandHistory } from './blast.digest';
import type { JobLoopLedger } from '../blast-log';
import type { MakerLogSink } from '../../../../src/crafting/maker-log';

/** The job file format; blast.sh puts it in the cache key, so a change here never hits an older cache entry. 2: clock_sha256
 * is the hash of the clock's identity, without its text (1 hashed the text too). 3: results_sha256 and results, the digest
 * of what the clock hash leaves out, for each alternative and for the job */
const FORMAT = 't1-blast-4';
const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };
const OUT = process.env.BLAST_OUT;
const CLAIMS = process.env.BLAST_CLAIMS || (OUT && path.join(OUT, '.claims'));
const MODE = process.env.BLAST_MODE ?? 'generate';
const ONE = process.env.BLAST_ONE === '1';
const LEDGER = process.env.BLAST_LEDGER;
const EXPLORE = process.env.CLOCK_EXPLORE === '1';
// CLOCK_CONFIRM_CUT (0: generate with the confirmation cut off, `confirmation_cut` false, see src/crafting/confirmation-cut.ts;
// key.py keys it) and BLAST_CUT_LOG (a folder: with it, one JSON line a cut, with the job's key, written to <folder>/<job>.jsonl;
// it changes no job file)
const CONFIRM_CUT_OFF = process.env.CLOCK_CONFIRM_CUT === '0';
/** The staged generation's flags (blast.sh --stages, --coverage); unset, the job runs generateClockAlternatives as before */
const STAGES = process.env.CLOCK_STAGES;
const STAGED = STAGES === undefined ? undefined : { stages: STAGES, coverage: process.env.CLOCK_COVERAGE, policy: { version: process.env.CLOCK_STAGED_POLICY } };
const CUT_LOG = process.env.BLAST_CUT_LOG;
const ONLY = process.env.BLAST_ONLY ? process.env.BLAST_ONLY.split(',') : undefined;
const SKIP = (process.env.BLAST_SKIP ?? '').split(',').filter(Boolean);
const GROUPS = (process.env.BLAST_GROUPS || 'config,fluid').split(',');
const { config_paths } = configPaths;
// the slowest first, so that the parallel processes finish together: by the seconds each job took on a CI runner
// (ci/record-durations.json, which `--shard` deals the jobs out by too); a job it does not list goes after those it does, in the
// order of the job list. The file is read from the package this script is installed in; a worktree without it keeps the order of the list
// (the utility science 480 build is skipped by default and takes ~1,000 s when it runs). BLAST_ORDER (blast.sh sets it) names a file of
// the seconds each job took in the last complete blast on this machine in the same mode (TypeScript, core or shadow), which then
// come first: a job it does not list keeps its CI seconds. Only the order the processes take the jobs in changes, not the job list
function measuredSeconds(): Record<string, number> {
    const read = (file: string) => {
        try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
        catch { return {}; }
    };
    const ci = read(path.resolve(__dirname, '../../../..', 'ci', 'record-durations.json'));
    return process.env.BLAST_ORDER ? { ...ci, ...read(process.env.BLAST_ORDER) } : ci;
}

/** The generation options a job sets itself (a variant's `options`, variant-jobs.ts): the proof of every start phase, which the blast's
 * cleared CLOCK_PROOF_PHASES cannot ask for */
type JobOptions = Pick<GenerateClockOptions, 'prove_start_phases'>;
export interface Job { group: string; name: string; config: () => Promise<any>; options?: JobOptions }
/** The front entrance (8) and front exit, backed up and on a moving config (4); a worktree from before master
 * b77cc09f has no front fixtures and so no front jobs (its job list, and key, stay the 74 of the four other groups) */
async function frontJobs(): Promise<Job[]> {
    const file = path.join(__dirname, '..', 'front-clock-fixtures.ts');
    if (!fs.existsSync(file)) return [];
    // a path, not a literal, so that a worktree without the file neither resolves nor typechecks the import
    const front = await import(file);
    return [...front.frontEntranceClockCases('different-items'), ...front.frontEntranceClockCases('same-item'),
        ...front.frontExitClockCases(true), ...front.frontExitClockCases(false)]
        .map(variant => ({ group: 'front', name: variant.name, config: async () => front.frontClockConfig(variant) }));
}
/** The 4 blocked-output configs (every speed at stack sizes 1-4); none in a worktree from before fb515464 */
async function blockedJobs(): Promise<Job[]> {
    const file = path.join(__dirname, '..', 'blocked-output-clock-fixtures.ts');
    if (!fs.existsSync(file)) return [];
    const blocked = await import(file);
    return blocked.blockedOutputClockCases()
        .map((variant: any) => ({ group: 'blocked', name: variant.name, config: async () => blocked.blockedOutputClockConfig(variant) }));
}
/** The container configs (a car, a tank, a cargo wagon between two inserters); none in a worktree from before them */
async function containerJobs(): Promise<Job[]> {
    const file = path.join(__dirname, '..', 'container-clock-fixtures.ts');
    if (!fs.existsSync(file)) return [];
    const containers = await import(file);
    return containers.containerClockCases()
        .map((variant: any) => ({ group: 'containers', name: variant.name, config: async () => containers.containerClockConfig(variant) }));
}
/** The variants: a sample with the options a test or a game recording sets on it, listed with what qualifies each in
 * tests/game/builds/variant-jobs.ts; none in a worktree from before it */
async function variantsJobs(): Promise<Job[]> {
    const file = path.join(__dirname, '..', 'variant-jobs.ts');
    if (!fs.existsSync(file)) return [];
    const variants = await import(file);
    return variants.variantJobs().map((variant: any) => ({ group: 'variants', name: variant.name, config: variant.config,
        ...(variant.options !== undefined && { options: variant.options }) }));
}
/** Modelled foundry chains, absent in worktrees from before the fluid fixtures. */
async function fluidJobs(): Promise<Job[]> {
    const file = path.join(__dirname, '..', 'fluid-clock-fixtures.ts');
    if (!fs.existsSync(file)) return [];
    const fluid = await import(file);
    return fluid.fluidClockJobs();
}
const base_jobs: Job[] = [
    ...Object.entries(config_paths).map(([name, file]) => ({ group: 'config', name, config: () => loadConfigFromFile(file as string) })),
    ...(['electromagnetic', 'same-item'] as const).flatMap(family => pickupClockSpeedCases(family).map(variant =>
        ({ group: 'pickup', name: variant.name, config: () => pickupClockConfig(variant) }))),
    ...(['different-items', 'same-item'] as const).flatMap(family => overHoodClockCases(family).map(variant =>
        ({ group: 'overhood', name: variant.name, config: async () => overHoodClockConfig(variant) }))),
];
export async function loadJobs(): Promise<Job[]> {
    const seconds = measuredSeconds();
    return [...base_jobs, ...await frontJobs(), ...await blockedJobs(), ...await containerJobs(), ...await variantsJobs(), ...await fluidJobs()]
        .sort((a, b) => (seconds[keyOf(b)] ?? 0) - (seconds[keyOf(a)] ?? 0))
        .filter(job => GROUPS.includes(job.group) && !SKIP.includes(job.name) && (!ONLY || ONLY.includes(job.name)));
}
export const keyOf = (job: Job) => `${job.group}-${job.name}`;

/** Records the functions of dist/ that run between two takes (V8 coverage that blast.recorder.ts started before the engine
 * loaded; none unless BLAST_FUNCTIONS is 1 and the inspector is there) */
function functionRecorder() {
    const coverage = (globalThis as any).__blastCoverage as { post: (method: string, params?: object) => Promise<any> } | undefined;
    if (process.env.BLAST_FUNCTIONS !== '1' || !coverage) return undefined;
    const { post } = coverage;
    const dist = path.resolve(__dirname, '../../../..', 'dist') + path.sep;
    const loaded = new Set<string>();
    const start = () => post('Profiler.startPreciseCoverage', { callCount: false, detailed: false });
    return {
        /** What ran since the last take (or since the recorder started): { loaded, executed } with paths relative to dist/ */
        async take() {
            const { result } = await post('Profiler.takePreciseCoverage');
            await post('Profiler.stopPreciseCoverage'); await start();
            const executed: Record<string, number[][]> = {};
            for (const script of result as Profiler.ScriptCoverage[]) {
                if (!script.url.startsWith('file://')) continue;
                const file = fileURLToPath(script.url);
                if (!file.startsWith(dist) || !file.endsWith('.js')) continue;
                const rel = path.relative(dist, file).split(path.sep).join('/');
                loaded.add(rel);
                const ran = script.functions.filter(fn => fn.ranges[0].count > 0).map(fn => [fn.ranges[0].startOffset, fn.ranges[0].endOffset]);
                if (ran.length) executed[rel] = ran;
            }
            return { loaded: [...loaded].sort(), executed };
        },
    };
}

const sha = (x: unknown) => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
/** JSON with every object's keys sorted; anything that is not plain data is named, so that it cannot hash as {} */
function canonical(x: unknown): unknown {
    if (x === null || typeof x !== 'object') return typeof x === 'function' ? `<function ${(x as any).name}>` : x;
    if (Array.isArray(x)) return x.map(canonical);
    if (x instanceof Map) return { '<Map>': [...x.entries()].map(([k, v]) => [canonical(k), canonical(v)]) };
    if (x instanceof Set) return { '<Set>': [...x.values()].map(canonical) };
    const proto = Object.getPrototypeOf(x);
    const named = proto && proto !== Object.prototype ? { '<class>': proto.constructor?.name } : {};
    return Object.fromEntries([...Object.entries(named), ...Object.keys(x).sort().map(k => [k, canonical((x as any)[k])])]);
}

/**
 * A value as canonical JSON for a comparison by value (BLAST_DUMP): as `canonical`, and also what JSON would lose or merge: an undefined
 * value, a number that is not finite, a bigint. A cycle stops the dump, so that it never compares as equal by leaving something out.
 */
function dumpOf(x: unknown, open: Set<object> = new Set()): unknown {
    if (x === undefined) return '<undefined>';
    if (typeof x === 'number') return Number.isFinite(x) ? x : `<number ${x}>`;
    if (typeof x === 'bigint') return `<bigint ${x}>`;
    if (typeof x === 'symbol') return `<symbol ${x.description}>`;
    if (x === null || typeof x !== 'object') return typeof x === 'function' ? `<function ${(x as any).name}>` : x;
    if (open.has(x)) throw new Error('BLAST_DUMP: the result has a cycle');
    open.add(x);
    try {
        if (Array.isArray(x)) return x.map(it => dumpOf(it, open));
        if (ArrayBuffer.isView(x)) return { '<view>': x.constructor.name, values: Array.from(x as unknown as ArrayLike<number | bigint>, it => dumpOf(it, open)) };
        if (x instanceof Map) return { '<Map>': [...x.entries()].map(([k, v]) => [dumpOf(k, open), dumpOf(v, open)]) };
        if (x instanceof Set) return { '<Set>': [...x.values()].map(it => dumpOf(it, open)) };
        const proto = Object.getPrototypeOf(x);
        const named = proto && proto !== Object.prototype ? { '<class>': proto.constructor?.name } : {};
        return Object.fromEntries([...Object.entries(named), ...Object.keys(x).sort().map(k => [k, dumpOf((x as any)[k], open)])]);
    } finally {
        open.delete(x);
    }
}

const DUMP = process.env.BLAST_DUMP;
/** Writes the whole result of a job to BLAST_DUMP, atomically */
function writeDump(key: string, result: unknown, kind = 'result') {
    if (!DUMP) return;
    fs.mkdirSync(DUMP, { recursive: true });
    const file = path.join(DUMP, `${key}.${kind}.json.zst`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, zstdCompressSync(Buffer.from(JSON.stringify(dumpOf(result)))));
    fs.renameSync(tmp, file);
}

/** The job list and each job's input, which blast.sh puts in the cache key (rewritten, atomically, when it differs): its config, and with
 * it its options where the job sets any, so that a job without options keeps the hash of its config alone */
async function writeJobList(jobs: Job[]) {
    const file = path.join(OUT!, '_jobs.json');
    const list = [];
    for (const job of jobs) {
        let config_sha256: string;
        try {
            const config = await job.config();
            config_sha256 = sha(JSON.stringify(canonical(job.options === undefined ? config : { config, options: job.options })));
        }
        catch (error: any) { config_sha256 = 'error:' + sha(`${error?.name}: ${error?.message}`); }
        list.push({ key: keyOf(job), group: job.group, name: job.name, config_sha256 });
    }
    list.sort((a, b) => a.key.localeCompare(b.key));
    const jobs_sha256 = sha(JSON.stringify({ format: FORMAT, list }));
    try { if (JSON.parse(fs.readFileSync(file, 'utf8')).jobs_sha256 === jobs_sha256) return; } catch { /* absent or partial */ }
    const body = { format: FORMAT, groups: GROUPS, skip: SKIP, only: ONLY ?? null, count: list.length, jobs_sha256, jobs: list };
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body, null, 1));
    fs.renameSync(tmp, file);
}

/** Descriptions Factorio's 500 bytes cut, the blueprints' own and their combinators', in an alternative's plain, modulo
 * and subtick blueprints (null in a worktree from before the count); compare.py lists any */
function descriptionsCut(result: any): number | null {
    const wasCut = (playerDescription as any).wasCut as ((description: string) => boolean) | undefined;
    if (!wasCut) return null;
    const blueprints = [result.blueprint, result.modulo_blueprint, result.subtick?.blueprint].filter(Boolean);
    return blueprints.filter((blueprint: any) => wasCut(blueprint.description ?? '')).length
        + blueprints.flatMap((blueprint: any) => blueprint.entities ?? [])
            .filter((entity: any) => wasCut(entity.player_description ?? '')).length;
}

/** expandStateTransitionHistory, where the build has it (a worktree from before the sealed histories has not, and its histories are plain) */
async function historyExpander(): Promise<ExpandHistory | undefined> {
    const file = path.resolve(__dirname, '../../../..', 'src', 'crafting', 'sequence', 'compact-history.ts');
    if (!fs.existsSync(file)) return undefined;
    // a path, not a literal, so that a worktree without the file neither resolves nor typechecks the import
    return (await import(file)).expandStateTransitionHistory;
}

/** The property module of the record (tests/game/builds/record-properties.ts), where the build has it: a worktree from before it
 * leaves `properties` out of its job files. A path, not a literal, so that a worktree without the file neither resolves nor typechecks the import */
async function propertyModule(): Promise<{ checkProperties: (job: string, config: any, generated: any) => unknown } | undefined> {
    const file = path.join(__dirname, '..', 'record-properties.ts');
    return fs.existsSync(file) ? import(file) : undefined;
}

/** The per-job checks (tests/game/builds/record-job-checks.ts), where the build has them: a worktree from before them leaves `checks` out of its
 * job files. A path, as above */
async function jobChecksModule(): Promise<{ runJobChecks: (job: string, config: any, generated: any) => unknown } | undefined> {
    const file = path.join(__dirname, '..', 'record-job-checks.ts');
    return fs.existsSync(file) ? import(file) : undefined;
}

/** The extra overrides of a run (BLAST_OVERRIDES): the flag that is on, in a pair of a flag off against on */
const EXTRA_OVERRIDES: Record<string, unknown> | undefined = process.env.BLAST_OVERRIDES ? JSON.parse(process.env.BLAST_OVERRIDES) : undefined;
const withExtraOverrides = (config: any) => EXTRA_OVERRIDES === undefined ? config : { ...config, overrides: { ...config.overrides, ...EXTRA_OVERRIDES } };

/** Writes what each run that asked for the fill did (BLAST_FILL_LOG), where the build has the fill; a path, as below. Returns the job to name in it */
async function fillLog(): Promise<{ job: string | undefined } | undefined> {
    const dir = process.env.BLAST_FILL_LOG;
    const file = path.resolve(__dirname, '../../../..', 'src', 'crafting', 'runner', 'steps', 'backpressure-fill-step.ts');
    if (!dir || !fs.existsSync(file)) return undefined;
    const named: { job: string | undefined } = { job: undefined };
    fs.mkdirSync(dir, { recursive: true });
    (await import(file)).observeFills((report: unknown) => fs.appendFileSync(path.join(dir, `${process.pid}.jsonl`), JSON.stringify({ job: named.job, ...(report as object) }) + '\n'));
    return named;
}

/** Open each collected job in the engine module this Vitest project runs (source or compiled). */
async function runCore(): Promise<() => () => void> {
    const engine = await import(path.resolve(__dirname, '../../../..', 'src', 'node', 'index.ts'));
    return engine.openNativeSession;
}

/** The maker log's writer (tests/game/builds/blast-log.ts), where the build has it: a worktree from before it writes no log. A path, as above */
async function makerLogModule(): Promise<typeof import('../blast-log') | undefined> {
    const file = path.join(__dirname, '..', 'blast-log.ts');
    return fs.existsSync(file) ? import(file) : undefined;
}

/** The staged generation (src/crafting/staged.ts), where CLOCK_STAGES asks for it; a worktree without it refuses the run. A path, as below */
async function stagedModule(): Promise<{ generateStaged: (config: any, options: any) => any; resumeStaged: (config: any, to: string, options: any) => any;
    valueKeyOf: (value: unknown) => string } | undefined> {
    if (STAGED === undefined) return undefined;
    const file = path.resolve(__dirname, '../../../..', 'src', 'crafting', 'staged.ts');
    if (!fs.existsSync(file)) throw new Error('CLOCK_STAGES is set, but this worktree has no staged generation (src/crafting/staged.ts)');
    return import(file);
}

/** Every alternative of a config, each exported clock hashed, and the selected one; with the properties and the per-job checks of the result, where the modules are there */
function clocksOf(config: any, job_options: JobOptions | undefined, expand: ExpandHistory | undefined, key: string, properties: Awaited<ReturnType<typeof propertyModule>>,
    job_checks_module: Awaited<ReturnType<typeof jobChecksModule>>, maker_log?: MakerLogSink, repeat_check = false,
    jobCheck: <T>(work: () => T) => T = work => work(), staged?: Awaited<ReturnType<typeof stagedModule>>) {
    // every per-job option, the same through both entries
    const options: GenerateClockOptions = { logger: quiet, ...job_options, ...(EXPLORE && { explore_strategies: true as const }), ...(maker_log && { makerLog: maker_log }),
        ...(repeat_check && { maker_log_repeat_check: true }), ...(CONFIRM_CUT_OFF && { confirmation_cut: false as const }), ...(CUT_LOG && { onConfirmationCut: (cut: object) => {
            fs.mkdirSync(CUT_LOG, { recursive: true }); fs.appendFileSync(path.join(CUT_LOG, `${key}.jsonl`), JSON.stringify({ job: key, ...cut }) + '\n');
        } }) };
    // `--stages improve`: resumeStaged's fresh Improve, which takes the generation's options alone
    const run = staged === undefined ? undefined : STAGES === 'improve' ? staged.resumeStaged(config, 'improve', options)
        : staged.generateStaged(config, { ...options, ...STAGED });
    const generated = run === undefined ? generateClockAlternatives(config, options) : run.legacy;
    writeDump(key, generated);
    // and the staged parts beside it, each pool entry without its clock, with the pool key of every listed clock's result
    if (run !== undefined) writeDump(key, { manifest: run.manifest, ledger: run.ledger, ...(run.exhaustive !== undefined && { exhaustive: run.exhaustive }),
        pool: run.pool.map(({ clock: _clock, raw: _raw, ...entry }: any) => entry),
        listed: generated.alternatives.map((clock: any) => ({ id: clock.id, result_key: staged!.valueKeyOf(clock.result) })) }, 'staged');
    const summary = (a: any) => {
        const exported = a.result.subtick ?? a.result;
        const with_text = { blueprint: encodeBlueprintFile({ blueprint: exported.blueprint }), schedule: exported.schedule };
        return {
            id: a.id, ...(a.maker !== undefined && { maker: a.maker }), verdict: a.verdict, holds: a.assessment.holds, rate: a.assessment.items_per_second,
            supply: a.belt?.kind ?? null, window_cycle_ticks: a.result.subtick?.clock.window_cycle_ticks ?? a.result.simulation_duration.ticks,
            wake_ups: a.assessment.wake_ups?.wake_ups_per_minute ?? a.result.stability_check?.as_built?.wake_ups?.wake_ups_per_minute ?? null,
            clock_sha256: sha(clockIdentity(exported)), text_sha256: sha(with_text), descriptions_cut: descriptionsCut(a.result), windows_sha256: sha(a.result.clock_windows), windows: a.result.clock_windows,
            // the cut of the clock's check, where the confirmation cut checked the dozen (never with CLOCK_CONFIRM_CUT=0)
            ...(a.result.stability_check?.as_built?.confirmation_cut !== undefined && { confirmation_cut: a.result.stability_check.as_built.confirmation_cut }),
            ...digestAlternative(a, expand),
            ...(a.assessment.proof_ledger !== undefined && { proof_ledger: a.assessment.proof_ledger }),
            ...(a.assessment.priced_proof !== undefined && { priced_proof: a.assessment.priced_proof }),
        };
    };
    const alternatives = generated.alternatives.map(summary);
    /** A clock as the explore summary lists it: the strategy that made it, its verdict and its cost, as the ranking compares them */
    const picked = (a: any) => {
        const exported = a.result.subtick ?? a.result;
        return { id: a.id, strategy: a.strategy.id ?? a.strategy.routing.router, tuning_method: a.strategy.tuning_method, verdict: a.verdict,
            meets_target_rate: a.ranking.meets_target_rate, wake_ups_per_minute: a.ranking.wake_ups_per_minute, clock_sha256: sha(clockIdentity(exported)) };
    };
    const explored = generated.explored === undefined ? undefined : {
        selected: generated.alternatives[generated.selected_index] === undefined ? null : picked(generated.alternatives[generated.selected_index]),
        best: generated.explored.best_index === null ? null : picked(generated.explored.alternatives[generated.explored.best_index]),
        beats_selection: generated.explored.beats_selection, same_as_shipped: generated.explored.same_as_shipped,
        alternatives: generated.explored.alternatives.map(picked),
    };
    const job_results = digestJob(generated);
    // the job's own digest: why_not_stable, the selected index and the ids, then every alternative's, in order
    const results_sha256 = sha([job_results.results_sha256, ...alternatives.map(a => a.results_sha256)]);
    // what the module finds on the live results, which no job file keeps; the seconds it took are measured here, beside the job's
    const started = Date.now();
    let checked: unknown;
    try { checked = jobCheck(() => properties?.checkProperties(key, config, generated)); }
    catch (error: any) { checked = { error: `${error?.name}: ${error?.message}` }; }
    // the checks of the job on the same result (never a second generation); the seconds likewise
    const checks_started = Date.now();
    let job_checks: unknown;
    try { job_checks = jobCheck(() => job_checks_module?.runJobChecks(key, config, generated)); }
    catch (error: any) { job_checks = { error: `${error?.name}: ${error?.message}` }; }
    return {
        selected_index: generated.selected_index, results_sha256, job_results,
        // the staged generation's own parts, under a key of their own (the pool is in the maker log)
        ...(run !== undefined && { staged: { stages: run.stages, coverage: run.coverage, policy: run.policy.version, manifest: run.manifest, ledger: run.ledger,
            // the exhaustive coverage's waits and its comparison of picks (staged-exhaustive.ts)
            ...(run.exhaustive !== undefined && { exhaustive: run.exhaustive }) } }),
        ...(checked !== undefined && { properties: { ...checked as object, seconds: (checks_started - started) / 1000 } }),
        ...(job_checks !== undefined && { checks: { ...job_checks as object, seconds: (Date.now() - checks_started) / 1000 } }),
        selected: alternatives[generated.selected_index], alternatives,
        ...(explored !== undefined && { explored }),
    };
}

test.skipIf(!OUT)('blast', async () => {
    fs.mkdirSync(OUT!, { recursive: true }); fs.mkdirSync(CLAIMS!, { recursive: true });
    const jobs = await loadJobs();
    // one job per process: blast.sh writes the job list first, and each process would build every config again
    if (!ONE || MODE === 'jobs' || !fs.existsSync(path.join(OUT!, '_jobs.json'))) await writeJobList(jobs);
    if (MODE === 'jobs') return;
    const expand = await historyExpander();
    const properties = await propertyModule();
    const job_checks = await jobChecksModule();
    const maker_log = await makerLogModule();
    const staged = await stagedModule();
    const recorder = functionRecorder();
    const fills = await fillLog();
    const openCore = await runCore();
    if (recorder) {
        // what ran before the first job: the engine loading and the job list. Every job depends on it, so it is a record of its own
        const startup = path.join(OUT!, '.functions', '.startup.json');
        fs.mkdirSync(path.dirname(startup), { recursive: true });
        fs.writeFileSync(`${startup}.${process.pid}.tmp`, JSON.stringify(await recorder.take()));
        fs.renameSync(`${startup}.${process.pid}.tmp`, startup);
    }
    for (const job of jobs) {
        const key = keyOf(job);
        // the claim: mkdir(2) makes the folder for one process only. Only "exists" is another's claim; any other error stops this process
        // (its slot counts a failure), where taking it as claimed would leave the job and could mark the run drained
        try { fs.mkdirSync(path.join(CLAIMS!, key)); } catch (error: any) { if (error?.code === 'EEXIST') continue; throw error; }
        // a line a claim, appended (one write each, so the lines of processes side by side never mix): blast.sh checks at the end that
        // no job was claimed twice in the run
        if (LEDGER) fs.appendFileSync(LEDGER, `${key} ${process.pid}\n`);
        await recorder?.take();
        const started = Date.now();
        let body: any;
        let loop_ledger: JobLoopLedger | undefined;
        const close = openCore();
        try {
            const config = withExtraOverrides(await job.config());
            if (fills) fills.job = key;
            // the maker log, only where BLAST_LOG asks for it: a generation with no sink builds no event and times nothing. It is written
            // before the job's result, as the footprint is: a result without its log is not made, and a log without a result is overwritten
            // the checks after the generation are counted to their own purpose (blast-log.ts `jobChecked`)
            const generate = (sink?: MakerLogSink, repeat_check = false, checked?: <T>(work: () => T) => T) =>
                clocksOf(config, job.options, expand, key, properties, job_checks, sink, repeat_check, checked, staged);
            const clocks = maker_log ? maker_log.generatedWithMakerLog(process.env, OUT!, { key, group: job.group, name: job.name },
                generate, work => { loop_ledger = work; }) : generate();
            body = { group: job.group, name: job.name, ...clocks };
        } catch (error: any) {
            body = { group: job.group, name: job.name, error: `${error?.name}: ${error?.message}` };
        } finally {
            close();
        }
        if (loop_ledger) body.loop_ledger = loop_ledger;
        body.seconds = (Date.now() - started) / 1000;
        if (recorder) {
            // before the job's result: a result without its record cannot be carried forward, a record without a result is overwritten
            const footprint = path.join(OUT!, '.functions', `${key}.json`);
            fs.writeFileSync(`${footprint}.${process.pid}.tmp`, JSON.stringify(await recorder.take()));
            fs.renameSync(`${footprint}.${process.pid}.tmp`, footprint);
        }
        const tmp = path.join(OUT!, `.${key}.json.${process.pid}.tmp`);
        fs.writeFileSync(tmp, JSON.stringify(body));
        fs.renameSync(tmp, path.join(OUT!, `${key}.json`));
        if (ONE) return;
    }
    if (ONE) fs.writeFileSync(path.join(OUT!, '.drained'), '');
}, 24 * 3600_000);
