// The run backend's Node half (src/crafting/plan/run-backend.ts holds the hook and the compare): loads the Rust core's add-on
// and installs it, where CORE_ADAPTER is set. Unset, `coreFromEnv` returns undefined: nothing is loaded, installed or written.
// Used by blast.blastrun.ts (by path, where CORE_ADAPTER is set) and by core-adapter.test.ts.
//
// A blast in core mode with every proven part of the core (the add-on built first with `npm run build:core-addon`):
//
//   CORE_ADAPTER=core CORE_ADAPTER_PROVEN=1 CORE_ADAPTER_LOG=<folder> bash scripts/blast/blast.sh run ...
//
//   CORE_ADAPTER=shadow|core      shadow: TypeScript makes every run, the core's is compared (with the second shadow);
//                                 core: the core makes the runs it can answer, TypeScript the rest (run-backend.ts)
//   CORE_ADAPTER_PROVEN=1         the proven set (core-result.ts `PROVEN_CORE_PARTS`): EXACT, PLANNING, EXPORT, SHARING,
//                                 OUTPUT_BELT, SUPPLY_TILES, COPIES_BELT, COPIES_SHAPES, ONE_COPY_SHAPES, BELT_LOSS, SILO,
//                                 COLD_AUTO, MIRRORED_ERRORS, ALONE, LADDER, SPAN and TAKES on; each of
//                                 those flags below, set to 0, turns its part off again (to find a part with a difference)
//   CORE_ADAPTER_ADDON=<file>     the Rust core built as a Node add-on (default: clock-generator-core/target/engine-node.node,
//                                 which `npm run build:core-addon` builds from the workspace)
//   CORE_ADAPTER_RADIUS=<file>    the pickup radius table the core takes (default: clock-generator-core/data/pickup-radius.json)
//   CORE_ADAPTER_LOG=<folder>     per job: <job>.jsonl (every difference, refusal and live member; in core mode a line a run)
//                                 and <job>.counts.json
//   CORE_ADAPTER_NEGATIVE=final-history   the negative control: every answer's first transfer of its final history ends a
//                                 tick later (unset in every real run)
//   CORE_ADAPTER_BATCH=1          the batch call (run-backend.ts beginPrefetchedRuns): the runs of a group a loop issues one
//                                 after another (today the taker-order checks) are made at once by the add-on's runJobBatch
//                                 on CORE_BATCH_THREADS threads (read by the add-on, default 1); the loop takes each answer in its
//                                 own order; counts.json `batch` (answers used, dropped unused, their ms) and `batch_threads`
//   CORE_ADAPTER_STOCK=runs|periods  the compact form the stock is asked in (core-result.ts `setStockForm`; default periods);
//                                 counts.json `stock_form`
//   CORE_ADAPTER_STOCK_CHECK=1    shadow mode: each answered stock run asked once more in the other form, both read and compared
//                                 (counts.json `stock_forms`)
//   CORE_ADAPTER_UNREAD=1|0       (default 1) a run whose callers read neither its final history nor its transitions (trial.ts, inside
//                                 run-backend.ts `withMembersUnread`) asks for neither (counts.json `unread`)
//   CORE_ADAPTER_AHEAD=1|0        (default 1) core mode leaves a run whose config the core refuses at its belts (a strategy, a
//                                 lane's consumption, supply rate or sharing) to TypeScript before its request is built; shadow
//                                 mode checks the rule against the core (counts.json `ahead`)
//   CORE_ADAPTER_ALONE=1          the hook for the lane check's run of one copy alone (run-backend.ts `aloneLaneRun`, from the
//                                 core's `drops`; counts.json `alone_hook`); unset, those runs pass the seam as readers
//   CORE_ADAPTER_EXACT=1          runs under a rate-pair setpoint or the option exact_window_cycle asked of the core
//                                 (core-result.ts `exactFallbackOf`); unset, they go to TypeScript by name
//   CORE_ADAPTER_SKIP=<job,...>   these blast job keys get no backend: TypeScript makes all their runs (a job with a difference)
//   CORE_ADAPTER_EXPORT=1         a belt strategy "normal" or "export" and a lane's numeric consumption asked of the core
//                                 (core-result.ts `configFallbackOf`); unset, those configs go to TypeScript
//   CORE_ADAPTER_SHARING=1        a lane's sharing "shared" or "per_copy" asked of the core; unset, to TypeScript
//   CORE_ADAPTER_OUTPUT_BELT=1    a config's output belt asked of the core on a run of one copy (its shapes, side belts,
//                                 splitter, side loads and stretch groups, as ONE_COPY_SHAPES says); unset, to TypeScript
//   CORE_ADAPTER_LADDER=1         the hook for the rate judge's ladder run of the copies (run-backend.ts `ladderLaneRun`: go_on_at
//                                 with stop_at, the judge asked between the core's calls; counts.json `ladder_hook`); unset, those
//                                 runs pass the seam as readers
//   The later parts of the core (core-result.ts `MergedParts`), each 1, 0 or unset (unset: as CORE_ADAPTER_PROVEN says;
//   off, to TypeScript). The flags above (ALONE, EXACT, EXPORT, SHARING, OUTPUT_BELT, LADDER) take 0 the same way:
//   CORE_ADAPTER_SUPPLY_TILES=1   a lane's supply_tiles
//   CORE_ADAPTER_COPIES_BELT=1    the output belt on a run of the copies (the loss hook; the ladder hook with the belt's hands)
//   CORE_ADAPTER_BELT_LOSS=1      a loss trial with the output belt installed on a run of one copy (plain, or a shape
//                                 ONE_COPY_SHAPES lets through)
//   CORE_ADAPTER_COPIES_SHAPES=1  stretch groups, side belts, splitters and side loads on a run of the copies
//   CORE_ADAPTER_STATED_SHAPES=1  those shapes stated by a run of one copy that does not install the belt (installed: always TypeScript)
//   CORE_ADAPTER_ONE_COPY_SHAPES=1  side belts, stretch groups, side loads and a splitter of priorities right/right or right/left on
//                                 a run of one copy, installed or stated (core-result.ts `unprovenFallbackOf`; no sample states
//                                 right/left); other splitters to TypeScript by name
//   CORE_ADAPTER_SILO=1           a rocket silo taken as a chest (core-result.ts `configFallbackOf`)
//   CORE_ADAPTER_COLD_AUTO=1      an inserter with no mode (or AUTO) in a run that is no planning run: the core routes it (fuel-only
//                                 and unplanned clocks) and refuses any other by name
//   CORE_ADAPTER_MIRRORED_ERRORS=1  where the core refuses a planning run's swings for the insertion limits, TypeScript's error
//                                 thrown from the refusal (core-result.ts `mirroredErrorOf`; counts.json `mirrored`)
//   CORE_ADAPTER_MIRRORED_CHECK=1 core mode: TypeScript's run made beside each such error and the two errors compared (counts.json
//                                 `mirror_checked`, `mirror_differ`; the run's line `check`)
//   CORE_ADAPTER_SPAN=1          the hook for the lane verdict's span run of the copies (run-backend.ts `copiesSpanRun`: the copies
//                                 member's made, run_last_tick and belt hands; counts.json `span_hook`); unset, those runs pass the seam as readers
//   CORE_ADAPTER_TAKES=1          the hook for the lane verdict's run of the copies read whole (run-backend.ts `copiesTakesRun`: the
//                                 copies member's takes, made, last tick, output belt, stops and taker hands; counts.json `takes_hook`);
//                                 unset, those runs pass the seam as readers
//   CORE_ADAPTER_PLANNING=1     planning runs (no cold start, `unclockedRun`'s) asked of the core with the members output_cycle_plan
//                                 and plan_marks, and their plan rebuilt (core-result.ts `planningRunOf`); unset, every planning
//                                 run to TypeScript
//   CORE_ADAPTER_PLANNING_SKIP=<job,...>  these jobs' planning runs go to TypeScript by name (a job with a planning difference)
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { installRunBackend, runBackendCounts, type CoreCall, type RunBackend } from '../../src/crafting/plan/run-backend';
import { PROVEN_CORE_PARTS, setExactRuns, setMergedParts, setPlanningRuns, setStockForm } from '../../src/crafting/plan/core-result';

/** What the add-on exports (napi-derive's camelCase names), written by hand */
export interface CoreBinding {
    openJob(dataPath: string, radiusPath: string): string;
    runJob(handle: number, request: string): string;
    /** The batch call: each answer byte for byte runJob's, made on CORE_BATCH_THREADS threads */
    runJobBatch?(handle: number, requests: string[]): { answers: string[]; memberMs: number[] };
    batchThreadCount?(): number;
    closeJob(handle: number): boolean;
    jobSizes(handle: number): string;
    panicCaughtForTest(): string;
}

/** Loads the add-on: a native module by Node's own require, which a Vite-transformed file reaches through createRequire */
export function loadCore(file: string): CoreBinding {
    return createRequire(__filename)(path.resolve(file)) as CoreBinding;
}

export const DATA_FILE = path.resolve(__dirname, '../../resources/data-filtered.json');
const CORE_WORKSPACE = path.resolve(__dirname, '../../../clock-generator-core');
const ADDON_FILE = path.join(CORE_WORKSPACE, 'target/engine-node.node');
const RADIUS_FILE = path.join(CORE_WORKSPACE, 'data/pickup-radius.json');

/** A job of the core: its handle, bound as the backend calls it */
export function openCoreJob(binding: CoreBinding, radius: string, data: string = DATA_FILE, batch = false): { handle: number; call: CoreCall; close(): void } {
    const opened = JSON.parse(binding.openJob(data, radius));
    if (opened.ok !== true) throw new Error(`the core refused the job: ${opened.refused}`);
    const handle = opened.handle as number;
    const runJobBatch = binding.runJobBatch;
    if (batch && runJobBatch === undefined) throw new Error('CORE_ADAPTER_BATCH: the add-on has no runJobBatch');
    const call: CoreCall = { run: request => binding.runJob(handle, request),
        ...(batch && runJobBatch !== undefined && { batch: (requests: string[]) => runJobBatch.call(binding, handle, requests) }) };
    return { handle, call, close: () => { binding.closeJob(handle); } };
}

/** The negative control on the core's side: the first transfer of the answer's final history ends a tick later */
export function laterFirstTransfer(answer: any): void {
    const entity = Array.isArray(answer.final_history) ? answer.final_history.find((it: any) => Array.isArray(it[1]) && it[1].length > 0) : undefined;
    if (entity !== undefined) entity[1][0][2] += 1;
}

/**
 * The blast's backend (CORE_ADAPTER): `begin` opens a core job and installs the backend; `end` uninstalls it and writes the
 * job's counts.
 */
export function coreFromEnv(env: Record<string, string | undefined>) {
    const mode = env.CORE_ADAPTER;
    if (!mode) return undefined;
    if (mode !== 'shadow' && mode !== 'core') throw new Error(`CORE_ADAPTER=${mode}: shadow or core`);
    const addon = env.CORE_ADAPTER_ADDON ?? ADDON_FILE, radius = env.CORE_ADAPTER_RADIUS ?? RADIUS_FILE, dir = env.CORE_ADAPTER_LOG;
    if (!dir) throw new Error(`CORE_ADAPTER=${mode} needs CORE_ADAPTER_LOG`);
    if (!fs.existsSync(addon)) throw new Error(`CORE_ADAPTER=${mode}: no add-on at ${addon}: build it with \`npm run build:core-addon\` or set CORE_ADAPTER_ADDON`);
    const negative = env.CORE_ADAPTER_NEGATIVE;
    if (negative !== undefined && negative !== 'final-history') throw new Error(`CORE_ADAPTER_NEGATIVE=${negative}: only final-history`);
    fs.mkdirSync(dir, { recursive: true });
    const batch_flag = env.CORE_ADAPTER_BATCH;
    if (batch_flag !== undefined && batch_flag !== '1') throw new Error(`CORE_ADAPTER_BATCH=${batch_flag}: 1 or unset`);
    const batch = batch_flag === '1';
    const stock_form = env.CORE_ADAPTER_STOCK ?? 'periods';
    if (stock_form !== 'runs' && stock_form !== 'periods') throw new Error(`CORE_ADAPTER_STOCK=${stock_form}: runs or periods`);
    const stock_check = env.CORE_ADAPTER_STOCK_CHECK;
    if (stock_check !== undefined && (stock_check !== '1' || mode !== 'shadow')) throw new Error(`CORE_ADAPTER_STOCK_CHECK=${stock_check}: 1 or unset, shadow mode only`);
    const unread_flag = env.CORE_ADAPTER_UNREAD ?? '1';
    if (unread_flag !== '0' && unread_flag !== '1') throw new Error(`CORE_ADAPTER_UNREAD=${unread_flag}: 1 (default) or 0`);
    const ahead_flag = env.CORE_ADAPTER_AHEAD ?? '1';
    if (ahead_flag !== '0' && ahead_flag !== '1') throw new Error(`CORE_ADAPTER_AHEAD=${ahead_flag}: 1 (default) or 0`);
    const proven_flag = env.CORE_ADAPTER_PROVEN;
    if (proven_flag !== undefined && proven_flag !== '1') throw new Error(`CORE_ADAPTER_PROVEN=${proven_flag}: 1 or unset`);
    const proven = proven_flag === '1';
    // a part's flag: 1 on, 0 off, unset as CORE_ADAPTER_PROVEN says for a part of the proven set (off for any other)
    const flagOf = (name: string, in_proven_set = false): boolean => {
        const value = env[name];
        if (value !== undefined && value !== '1' && value !== '0') throw new Error(`${name}=${value}: 1, 0 or unset`);
        return value === undefined ? proven && in_proven_set : value === '1';
    };
    const parts = PROVEN_CORE_PARTS, merged = parts.merged;
    const alone = flagOf('CORE_ADAPTER_ALONE', parts.hooks.alone);
    setExactRuns(flagOf('CORE_ADAPTER_EXACT', parts.exact));
    setMergedParts({ exports: flagOf('CORE_ADAPTER_EXPORT', merged.exports), sharing: flagOf('CORE_ADAPTER_SHARING', merged.sharing),
        output_belt: flagOf('CORE_ADAPTER_OUTPUT_BELT', merged.output_belt), supply_tiles: flagOf('CORE_ADAPTER_SUPPLY_TILES', merged.supply_tiles),
        copies_belt: flagOf('CORE_ADAPTER_COPIES_BELT', merged.copies_belt), belt_loss: flagOf('CORE_ADAPTER_BELT_LOSS', merged.belt_loss),
        copies_shapes: flagOf('CORE_ADAPTER_COPIES_SHAPES', merged.copies_shapes), stated_shapes: flagOf('CORE_ADAPTER_STATED_SHAPES'),
        one_copy_shapes: flagOf('CORE_ADAPTER_ONE_COPY_SHAPES', merged.one_copy_shapes), silo: flagOf('CORE_ADAPTER_SILO', merged.silo),
        cold_auto: flagOf('CORE_ADAPTER_COLD_AUTO', merged.cold_auto), mirrored_errors: flagOf('CORE_ADAPTER_MIRRORED_ERRORS', merged.mirrored_errors) });
    const mirror_check = flagOf('CORE_ADAPTER_MIRRORED_CHECK');
    if (mirror_check && mode !== 'core') throw new Error('CORE_ADAPTER_MIRRORED_CHECK=1: core mode only');
    const ladder = flagOf('CORE_ADAPTER_LADDER', parts.hooks.ladder);
    const span = flagOf('CORE_ADAPTER_SPAN', parts.hooks.span);
    const takes = flagOf('CORE_ADAPTER_TAKES', parts.hooks.takes);
    const skipped = new Set((env.CORE_ADAPTER_SKIP ?? '').split(',').map(key => key.trim()).filter(key => key.length > 0));
    const planning = flagOf('CORE_ADAPTER_PLANNING', parts.planning);
    const planning_skipped = new Set((env.CORE_ADAPTER_PLANNING_SKIP ?? '').split(',').map(key => key.trim()).filter(key => key.length > 0));
    setStockForm(stock_form);
    const binding = loadCore(addon);
    const batch_threads = batch ? binding.batchThreadCount?.() ?? null : null;
    let open: { job: string; fd: number; core: ReturnType<typeof openCoreJob>; started: number; events: unknown[] } | undefined;
    return {
        begin(job: string) {
            // a job left to TypeScript: no backend, no core job; its counts say so
            if (skipped.has(job)) {
                fs.writeFileSync(path.join(dir, `${job}.counts.json`), JSON.stringify({ job, pid: process.pid, skipped: true }, null, 1));
                return;
            }
            const core = openCoreJob(binding, radius, DATA_FILE, batch);
            const fd = fs.openSync(path.join(dir, `${job}.jsonl`), 'wx');
            // the events are kept and written when the job ends: no write in the timed path of a run
            const events: unknown[] = [];
            const backend: RunBackend = { mode, core: core.call, log: event => { events.push(event); },
                ...(unread_flag === '1' && { unread: true }), ...(stock_check === '1' && { checkStockForms: true }),
                ...(ahead_flag === '1' && { refuseAhead: true }), ...(alone && { alone: true }), ...(ladder && { ladder: true }), ...(span && { span: true }),
                ...(takes && { takes: true }), ...(mirror_check && { checkMirrored: true }), ...(negative === 'final-history' && { alterAnswer: laterFirstTransfer }) };
            if (planning && planning_skipped.has(job)) setPlanningRuns(false, 'planning run of a job left to TypeScript (CORE_ADAPTER_PLANNING_SKIP)');
            else setPlanningRuns(planning);
            installRunBackend(backend);
            open = { job, fd, core, started: Date.now(), events };
        },
        end(error?: string) {
            if (open === undefined) return;
            const counts = runBackendCounts();
            installRunBackend(undefined);
            setPlanningRuns(false);
            const sizes = JSON.parse(binding.jobSizes(open.core.handle));
            open.core.close();
            for (const event of open.events) fs.writeSync(open.fd, JSON.stringify(event) + '\n');
            fs.closeSync(open.fd);
            fs.writeFileSync(path.join(dir, `${open.job}.counts.json`), JSON.stringify({ job: open.job, pid: process.pid, ...counts, core_job: sizes, batch_threads,
                seconds: (Date.now() - open.started) / 1000, error: error ?? null }, null, 1));
            open = undefined;
        },
    };
}
