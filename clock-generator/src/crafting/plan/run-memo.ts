import type { BuildRun, RunOptions, SimulationStabilityCheck } from "./unclocked-run";
import type { Config } from "../../config";
import type { DisturbanceTrialAssessment } from "../trial";
import type { CopiesTrialVerdict } from "../shared-lane-trial";
import type { SharedLaneJudgement } from "../shared-lane-verdict";
import { SampledStartMemo } from "./sampled-start-memo";
import { ShortStartMemo } from "./short-start-memo";
import { beginBackendProofCache, endBackendProofCache } from "./run-backend";

/**
 * A run shorter than this is simulated again rather than kept. A run of 100,000 ticks takes seconds; a shorter one
 * costs less to make again than the memory of its histories, so a generation of builds with short window cycles keeps none.
 */
export const RUN_MEMO_MIN_TICKS = 100_000;

/** A stage is below the raw memo's floor on both measures, after the observed simulator miss completed. */
export function shortSampledStart(requested: number, executed: number | undefined, allow_native_hit = false): boolean {
    return Number.isFinite(requested) && requested > 0 && requested < RUN_MEMO_MIN_TICKS
        && executed !== undefined && Number.isSafeInteger(executed) && executed >= (allow_native_hit ? 0 : 1)
        && executed < RUN_MEMO_MIN_TICKS;
}

/**
 * The most ticks of runs the memo keeps at once; the run used longest ago goes first. A kept run holds its histories,
 * and on the processing-unit export sample (window cycles of 116,160 ticks) a memo without a limit took the generation past a
 * heap of 3,000 MB, where it ran 77 s without one.
 */
export const RUN_MEMO_MAX_TICKS = 4_000_000;

/** How deep a value may nest to be written: a config is a few levels deep, so more is a value that refers to itself */
const MAX_DEPTH = 64;

/**
 * What a value is, written out as a key, or null where it holds something a key cannot tell apart from another value:
 * a function, a class instance, a number that is not finite, a value that nests without end. Plain objects are written with their members in the
 * order they have (two configs that differ in it are two keys, so a hit never rests on the order not mattering), a
 * member that is undefined apart from one that is not there, and a Map or a Set in the order of its entries.
 */
export function canonicalKey(value: unknown): string | null {
    const out: string[] = [];
    return write(value, out, 0) ? out.join("") : null;
}

function write(value: unknown, out: string[], depth: number): boolean {
    switch (typeof value) {
        case "string":
            out.push(JSON.stringify(value));
            return true;
        case "boolean":
        case "undefined":
            out.push(String(value));
            return true;
        case "number":
            if (!Number.isFinite(value)) return false;
            out.push(Object.is(value, -0) ? "-0" : String(value));
            return true;
        case "object":
            return depth < MAX_DEPTH && writeObject(value, out, depth + 1);
        default:
            return false;
    }
}

function writeObject(value: object | null, out: string[], depth: number): boolean {
    if (value === null) {
        out.push("null");
        return true;
    }
    if (Array.isArray(value)) {
        out.push("[");
        for (let index = 0; index < value.length; index++) {
            if (index > 0) out.push(",");
            if (!write(value[index], out, depth)) return false;
        }
        out.push("]");
        return true;
    }
    if (value instanceof Map || value instanceof Set) {
        out.push(value instanceof Map ? "Map{" : "Set{");
        let first = true;
        for (const entry of value instanceof Map ? value.entries() : value.values()) {
            if (!first) out.push(",");
            first = false;
            if (!write(entry, out, depth)) return false;
        }
        out.push("}");
        return true;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    out.push("{");
    let first = true;
    for (const [member, entry] of Object.entries(value)) {
        if (!first) out.push(",");
        first = false;
        out.push(JSON.stringify(member), ":");
        if (!write(entry, out, depth)) return false;
    }
    out.push("}");
    return true;
}

/**
 * The runs of a build that one generation makes more than once. A run (`runBuild`) is a function of its config and its
 * options and of nothing else that changes while a generation lasts, so the second run of the same pair is the first's
 * result: the lower swing counts are planned again by their own alternatives, and alternatives with the same windows
 * are checked from the same starts. The memo lives as long as the generation that opened it (`withRunMemo`), so no
 * generation meets the runs of another, and a change of the game data or of the engine between two of them cannot
 * leave a run behind.
 *
 * It also keeps what the backpressure loss trials of a clock found (`disturbanceTrial`): the trials are many short runs
 * of the build, each too short to be kept above, and a clock is tried by the alternative that picks its windows and by
 * the one that assesses it.
 */
export class RunMemo {
    /** Runs handed out again, to count what the memo saved */
    hits = 0;
    private readonly kept = new Map<string, BuildRun>();
    private kept_ticks = 0;
    /** Measurements reused between a quick check and its own strict confirmation. */
    readonly sampled_starts: SampledStartMemo | undefined;
    readonly short_starts?: { shifts: ShortStartMemo<SimulationStabilityCheck>; hands: ShortStartMemo<number> };
    reuse_short_starts = true;

    constructor(
        readonly min_ticks: number = RUN_MEMO_MIN_TICKS,
        readonly max_ticks: number = RUN_MEMO_MAX_TICKS,
        reuse_sampled_starts = false,
        readonly record_proof = true,
    ) {
        if (reuse_sampled_starts) {
            this.sampled_starts = new SampledStartMemo();
            this.short_starts = { shifts: new ShortStartMemo(), hands: new ShortStartMemo() };
        }
    }

    /** Runs kept so far */
    get size(): number {
        return this.kept.size;
    }

    /** What the backpressure loss trials of a clock found, by what they are a function of (see `disturbanceTrial`) */
    private readonly losses = new Map<string, DisturbanceTrialAssessment>();
    /** Verdicts handed out again */
    loss_hits = 0;

    /** What the trials on the copies that share a lane found about a clock (see `copiesTrial`), by what they are a function of */
    private readonly copies_trials = new Map<string, CopiesTrialVerdict | null>();
    /** Verdicts of the trials on the copies handed out again */
    copies_trial_hits = 0;

    /** Clocks the trials on the copies were made for */
    get copies_trials_made(): number {
        return this.copies_trials.size;
    }

    /** What the check of the lanes the copies share found about a clock (see `sharedLaneCheck`), by what it is a function of */
    private readonly shared_lane_checks = new Map<string, SharedLaneJudgement>();
    /** Checks of the shared lanes handed out again */
    shared_lane_check_hits = 0;

    /** What the checks of a set of windows found (see `judgement`), by what they are a function of */
    private readonly judgements = new Map<string, string | null>();
    /** Judgements handed out again */
    judgement_hits = 0;

    /**
     * The judgement of a check that yields a reason or null (the reason a set of windows was dropped, null where it was
     * kept), a function of nothing but the key: the one kept, or the one `judged` makes. Only the reason is kept, none of
     * the runs behind it, and the alternatives that make the same clock more than once ask it once.
     */
    judgement(key: string, judged: () => string | null): string | null {
        if (this.judgements.has(key)) {
            this.judgement_hits++;
            return this.judgements.get(key)!;
        }
        const judgement = judged();
        this.judgements.set(key, judgement);
        return judgement;
    }

    /**
     * The verdict of the loss trials of a clock: the one kept, or the one `tried` makes. A clock that cannot be tried
     * is tried again, so that what is logged about it is logged by each.
     */
    disturbanceTrial(key: string, tried: () => DisturbanceTrialAssessment): DisturbanceTrialAssessment {
        const kept = this.losses.get(key);
        if (kept !== undefined) {
            this.loss_hits++;
            return kept;
        }
        const verdict = tried();
        if (verdict.disturbance_trial !== null) {
            this.losses.set(key, verdict);
        }
        return verdict;
    }

    /**
     * The verdict of the trials of a clock on the copies that share a lane (shared-lane-trial.ts): the one kept, or the one
     * `tried` makes (null where none is made). The alternatives that list one clock more than once, and a maker that judged the
     * clock before it is listed, try it once. Trials that stop with an error keep nothing.
     */
    copiesTrial(key: string, tried: () => CopiesTrialVerdict | null): CopiesTrialVerdict | null {
        if (this.copies_trials.has(key)) {
            this.copies_trial_hits++;
            return this.copies_trials.get(key)!;
        }
        const verdict = tried();
        this.copies_trials.set(key, verdict);
        return verdict;
    }

    /**
     * The check of the lanes a clock's copies share (shared-lane-verdict.ts): the one kept, or the one `judged` makes. A check that
     * stops with an error keeps nothing.
     */
    sharedLaneCheck(key: string, judged: () => SharedLaneJudgement): SharedLaneJudgement {
        const kept = this.shared_lane_checks.get(key);
        if (kept !== undefined) {
            this.shared_lane_check_hits++;
            return kept;
        }
        const judgement = judged();
        this.shared_lane_checks.set(key, judgement);
        return judgement;
    }

    /**
     * Whether the memo takes a run with these options: not one that is debugged, nor one that records a series of
     * every tick (stock, fuel levels, a timeline), which is asked for once and is large to keep.
     */
    static accepts(options: RunOptions): boolean {
        return options.timeline_recording === undefined
            && options.machine_stock !== true && options.fuel_levels !== true
            // a run something is put into is its own
            && options.build_copies === undefined;
    }

    /** The run of this config and these options: the one kept, or the one `simulate` makes (kept when it is long enough) */
    run(config: Config, options: RunOptions, simulate: () => BuildRun): BuildRun {
        // the logger writes about the run and changes nothing in it; the options that would are all in the key, fractional
        // swings apart, so that where the options name it among them does not part two keys of the same run
        const { logger, fractional_swings, ...read } = options;
        const key = canonicalKey([config, read, fractional_swings === true]);
        const kept = key === null ? undefined : this.kept.get(key);
        if (kept !== undefined) {
            this.hits++;
            // the last used at the end: the first is the one used longest ago
            this.kept.delete(key!);
            this.kept.set(key!, kept);
            return handedOut(kept);
        }
        const run = simulate();
        if (key !== null && run.ticks_simulated >= this.min_ticks && run.ticks_simulated <= this.max_ticks) {
            this.kept.set(key, handedOut(run));
            this.kept_ticks += run.ticks_simulated;
            for (const [oldest, dropped] of this.kept) {
                if (this.kept_ticks <= this.max_ticks) break;
                this.kept.delete(oldest);
                this.kept_ticks -= dropped.ticks_simulated;
            }
        }
        return run;
    }
}

/**
 * A run for one caller to take. What a clock's check writes into its run, the stability check, is a copy of its own,
 * so that no caller finds what another wrote; the rest of a run is only read.
 */
function handedOut(run: BuildRun): BuildRun {
    return withOwnStabilityCheck(run, { ...run.stability_check });
}

/**
 * A copy of a run with a stability check of its own. The property descriptors are copied, not the values, so that a history
 * getter stays a getter: a history the run left unread is asked only when a caller reads it, once for every copy.
 */
export function withOwnStabilityCheck<T extends { stability_check: object }>(run: T, stability_check: T["stability_check"]): T {
    const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(run)) as T;
    copy.stability_check = stability_check;
    return copy;
}

let open: RunMemo | undefined;

/** The memo of the generation that is running, if one is */
export function currentRunMemo(): RunMemo | undefined {
    return open;
}

export function currentReusableShortStarts(): RunMemo["short_starts"] {
    return open?.reuse_short_starts ? open.short_starts : undefined;
}

/** Tightening keeps its own physical checks across its passes. */
export function withoutShortStartMemo<T>(work: () => T): T {
    const memo = open;
    if (memo === undefined || !memo.reuse_short_starts) return work();
    memo.reuse_short_starts = false;
    try { return work(); }
    finally { memo.reuse_short_starts = true; }
}

/**
 * Runs a generation with a memo of its runs, which is gone when it ends, however it ends. A generation inside one that
 * is already running shares its memo. The generation has to be synchronous: the memo is closed when `generate` returns.
 * Omitting `record_proof` preserves proof recording.
 */
export function withRunMemo<T>(generate: () => T, min_ticks?: number, max_ticks?: number, record_proof?: boolean): T {
    return inRunMemo(generate, min_ticks, max_ticks, false, record_proof);
}

/** The quiet command can keep sampled measurements when it owns the generation and its data. */
export function withQuietSampledStarts<T>(generate: () => T, record_proof?: boolean): T {
    return inRunMemo(generate, undefined, undefined, true, record_proof);
}

function inRunMemo<T>(generate: () => T, min_ticks?: number, max_ticks?: number, reuse_sampled_starts = false, record_proof?: boolean): T {
    if (open !== undefined) return generate();
    open = new RunMemo(min_ticks, max_ticks, reuse_sampled_starts, record_proof);
    try {
        beginBackendProofCache();
        return generate();
    } finally {
        open = undefined;
        endBackendProofCache();
    }
}
