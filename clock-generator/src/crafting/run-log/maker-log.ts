/**
 * The maker log: what each maker made in a generation and why clocks were dropped, as events a caller reads and writes
 * where it likes (the blast writes one file a job, `scripts/blast/blast.sh run --log`; the schema is in `scripts/blast/MAKER-LOG.md`).
 *
 * Off unless a caller passes `maker_log` to `generateClockAlternatives`: with no sink no event is built, no clock is
 * timed, and nothing a generation computes changes. The log only reads what the generation computed; it never asks
 * for a check the generation did not run.
 *
 * Reasons are codes with numbers, never sentences (`MakerReason`). The sentence a reason has in a result is the result's
 * own and is not changed by the log.
 */

import type { ClockAlternative } from "../alternatives/alternatives-types";
import type { ClockRunForLog, OneCopyForLog } from "./one-copy-log";
import type { SharedLanesForLog } from "../shared-lanes/shared-lane-log";
import { withTickLedger, withTickMaker, type TickLedgerCount } from "./tick-ledger";
import { inStagedSlot } from "../alternatives/staged-capture";

/** The format of the log, on the `job` event: a field's name and meaning do not change, a new field, a field less or a changed meaning is a new number */
export const MAKER_LOG_FORMAT = "maker-log-17";

/** A reason as a code with numbers: the fields a code has are those `MAKER_REASON_CODES` lists for it */
export interface MakerReason {
    code: string;
    [field: string]: number | string | boolean | null | undefined;
}

/**
 * Every code of a reason and the fields it has besides `code`, so that a reader can tell a code it does not know from one it
 * does (`scripts/blast/MAKER-LOG.md` says what each means). `other` is a reason no site gave a code: it is a fault of the
 * log, and the blast has none.
 */
export const MAKER_REASON_CODES = {
    // a maker that made no clock (event `not_made`), and the Coordinated Sources compositions that were not made
    takes_from_belt: ["inserter", "source_kind"],
    has_drills: [],
    no_search_pick: ["search"],
    fractional_swings_over_limit: ["sub_cycle", "swings_required", "swings_max", "total_swings", "cycle_multiplier"],
    output_share_limit: ["hands_required", "window_cycle_ticks"],
    primitive_grouped_hand_limit: ["inserter", "machine", "hands_required", "hands_fit"],
    observed_window_cycle_limit: ["window_cycle_ticks", "limit_ticks"],
    time_study_missing_window: ["inserter", "lcm", "window_cycle_ticks"],
    time_study_smaller_refused: ["terminal_swing_count", "lcm", "cause"],
    takt_output_hands: ["stage", "cycle", "terminal_swing_count", "window_cycle_ticks", "inserter", "item",
        "allowed_hands", "allowed_items", "started", "picked", "dropped", "first_excess_tick"],
    takt_witness_unproved: ["cause", "inserter", "shift"],
    takt_output_trace: ["stage", "cycle", "terminal_swing_count", "window_cycle_ticks", "cause"],
    window_cycle_not_whole: ["window_cycle_ticks"],
    no_source_has_choice: [],
    recommended_not_a_part: [],
    plans_on_other_window_cycle: ["planned_ticks", "recommended_ticks"],
    keeps_recommended_clock: [],
    same_as_listed_clock: [],
    // metered takers: no source hands to two or more target machines, or no output swing count up to the most gives windows that hold
    metered_window_unproved: ["inserter", "cause"],
    metered_plan_override: ["terminal_swing_count", "lcm"],
    no_metered_takers: ["target_machines"],
    no_count_holds: ["swings_max", "whole_counts", "as_built_refusals", "margin_refusals"],
    // a maker whose clock exports no control because its planning run moved no item
    planning_run_moved_nothing: ["window_cycle_ticks", "expected_items"],
    // a clock in whose window cycle no enable window that the user gives an inserter opens
    own_windows_closed: ["window_cycle_ticks"],
    // Backward Scheduling: why it made no clock, and a clock that its own calculation accepted and that is listed as another verdict than stable
    no_whole_hand_period: ["cause", "inserter"],
    copies_share_a_lane: ["copies", "inserter"],
    open_kit: ["machine", "item", "inserter"],
    no_clock_proven: ["clocks_tried", "walks", "ticks"],
    walk_limit: ["limit_ticks", "walks", "ticks"],
    proven_not_stable: ["window_cycle_ticks", "verdict"],
    // a clock, part or composition that was made and is not listed or taken
    not_stable: ["verdict"],
    margin_check: ["check", "shift_ticks", "group_size"],
    does_not_hold: ["stage"],
    loss_trial_one_copy: ["tried"],
    does_not_hold_with_copies: ["check"],
    // a part not taken by Coordinated Sources
    cycle_does_not_divide: ["part_window_cycle_ticks", "shared_window_cycle_ticks"],
    not_counted: [],
    does_not_hold_alone: ["source", "check", "items", "expected_items"],
    same_windows_as_part: ["part"],
    // a listed clock of a job whose copies share a lane, with no facts of the lanes (event `lane_facts`)
    not_run_with_copies: ["cause"],
    // a listed clock with no timetable of its run of one copy, no ledger, or no repeat check (events `timetable`, `ledger`, `repeat_check`)
    no_run_of_one_copy: ["cause"],
    not_repeat_checked: ["cause"],
    other: [],
} as const satisfies Record<string, readonly string[]>;

export type MakerReasonCode = keyof typeof MAKER_REASON_CODES;

/** A reason of a code with its fields */
export function reasonOf(code: MakerReasonCode, fields: Record<string, number | string | boolean | null | undefined> = {}): MakerReason {
    return { code, ...fields };
}

/** An error whose message is the sentence a result shows and whose `reason` is the log's code for it */
export class CodedError extends Error {
    readonly reason: MakerReason;

    constructor(message: string, reason: MakerReason, options?: ErrorOptions) {
        super(message, options);
        this.reason = reason;
    }
}

/** The code of a reason an error carries (a `CodedError`, or any error with a `reason` of its own); `other` for an error that carries none */
export function reasonOfError(error: unknown): MakerReason {
    const reason = error instanceof Error ? (error as { reason?: unknown }).reason : undefined;
    return typeof reason === "object" && reason !== null && typeof (reason as MakerReason).code === "string" ? reason as MakerReason : reasonOf("other");
}

/** An event of the log; `event` names its kind (`MAKER_LOG_EVENTS`) */
export interface MakerLogEvent {
    event: string;
    [field: string]: unknown;
}

/** The events, in the order a log lists them (the order they are made in within a kind) */
export const MAKER_LOG_EVENTS = ["job", "job_lanes", "clock", "windows", "lane_facts", "timetable", "ledger", "repeat_check", "composition", "part",
    "neighbour", "neighbour_outcome", "region_stagger", "not_made", "takt_step", "takt_listed", "find_preview", "find_confirmed", "find_examined", "ticks", "shadow", "stage_ticks",
    "staged_manifest", "staged_pool", "proof_cache", "seconds"] as const;

export type MakerLogSink = (event: MakerLogEvent) => void;

/** One outer log for a fresh pair of stages. Only Find publishes arrivals. */
export function stageLogs(log?: MakerLogSink) {
    const held = new Map<string, MakerLogEvent>();
    const find: MakerLogSink = event => {
        if (["ticks", "shadow", "stage_ticks", "seconds", "staged_manifest", "staged_pool"].includes(event.event)) held.set(event.event, event);
        else log?.(event);
    };
    const improve: MakerLogSink = event => {
        if (!log || ["find_examined", "find_confirmed", "find_preview"].includes(event.event)) return;
        const first = held.get(event.event);
        if (first && ["ticks", "shadow", "stage_ticks"].includes(event.event)) {
            const both = (key: string) => [...first[key] as unknown[], ...event[key] as unknown[]];
            const cuts = event.cut_reasons as Record<string, number> | undefined;
            const earlier = first.cut_reasons as Record<string, number> | undefined;
            log({ ...event, rows: both("rows"),
                ...(cuts && earlier && { cut_reasons: Object.fromEntries(Object.entries(cuts).map(([key, count]) => [key, count + earlier[key]])) }),
                ...(event.memo_hits && first.memo_hits ? { memo_hits: both("memo_hits") } : {}) });
        } else log(event);
    };
    return { find, improve, finishFind: () => held.forEach(event => log?.(event)) };
}

/**
 * The `ticks` event: the ticks the generation simulated and the runs it made, by maker, purpose and stage (`tick-ledger.ts`).
 * One event a job, with a row for each maker, purpose and loop that ran, never a line for a tick or a run.
 */
export function ticksEventOf(count: TickLedgerCount): MakerLogEvent {
    return { event: "ticks", rows: count.rows.map(row => ({ maker: row.maker, purpose: row.purpose, stage: row.stage,
        loop: row.loop, runs: row.runs, ticks: row.ticks, left_out: row.left_out ?? 0,
        ...(row.credited_ticks !== undefined && { credited_ticks: row.credited_ticks }) })), cut_reasons: count.cut_reasons,
        memo_hits: count.memo_hits.map(hit => ({ maker: hit.maker, purpose: hit.purpose, hits: hit.hits })) };
}

/**
 * The `stage_ticks` event of a staged generation (`staged.ts`): the ticks by layer and pass (`bucket`, `tickBucketOf`) and maker, a row for
 * each, read from the same count as `ticks`. Only where work named a bucket: a generation that is not staged has none.
 */
export function stageTicksEventOf(count: Pick<TickLedgerCount, "buckets">): MakerLogEvent | undefined {
    if (count.buckets === undefined) return undefined;
    return { event: "stage_ticks", rows: count.buckets.map(row => ({ bucket: row.bucket, maker: row.maker, runs: row.runs, ticks: row.ticks })) };
}

/**
 * The `shadow` event: what each warm-up gave, read against the judged cycle (`tick-ledger.ts`). One event a job, with a row for each
 * maker, purpose and outcome, and cycle: a count of warm-up runs, never a line for a run.
 */
export function shadowEventOf(count: TickLedgerCount): MakerLogEvent {
    return { event: "shadow", rows: count.shadows.map(row => ({ maker: row.maker, purpose: row.purpose, outcome: row.outcome, cycle: row.cycle, stays: row.stays,
        ran: row.ran, asked: row.asked, runs: row.runs })) };
}

/** The seconds a log counts, by what they were spent on */
export type MakerSecondsKind = "shared_lane_check" | "copies_trial" | "loss_trials_one_copy" | "timetable" | "repeat_check";
const SECONDS_KINDS: readonly MakerSecondsKind[] = ["shared_lane_check", "copies_trial", "loss_trials_one_copy", "timetable", "repeat_check"];

interface Scope {
    sink: MakerLogSink;
    started: number;
    completed_clocks: WeakMap<object, number>;
    /** Seconds each maker took, by its slot (`ClockAlternative.maker`) */
    makers: Map<string, number>;
    checks: Map<MakerSecondsKind, number>;
    /** What the check of the shared lanes kept for the log of each clock made, by the clock's result (`noteClockLanes`) */
    lanes: WeakMap<object, ClockLanesForLog>;
    /** What the log kept of each run of one copy whose wakeups a check counted, by the wakeups it counted (`noteRunOfOneCopy`) */
    one_copy: WeakMap<object, OneCopyForLog>;
    /** How each clock made is run on one copy, by the clock's result (`noteClockRun`) */
    runs: WeakMap<object, ClockRunForLog>;
    /** What the Takt window room step noted of each clock it kept, by the clock's windows (`noteTaktStep`) */
    takt: WeakMap<object, TaktStepNote>;
    /** Whether the generation asked for the repeat check (`MakerLogOptions.repeat_check`) */
    repeat_check: boolean;
}

/** The call of a whole-tick Takt clock that asked for the window room step: the primary, or a swing count's call with its count */
export interface TaktStepAttempt {
    call: "primary" | "higher_swings" | "lower_swings";
    /** The output swings of a swing count's call */
    swings?: number;
}

/** What the Takt window room step kept a clock with: the call, the count, the steady cycle its windows are read off and the room added */
export interface TaktStepNote {
    attempt: TaktStepAttempt;
    /** The output swings each output cycle the plan was made at, where the config sets them */
    count: number | null;
    steady_cycle: number;
    transform: "hand_rest";
    output_shares?: "equal";
}

/** What a generation asks of its log besides the events */
export interface MakerLogOptions {
    /**
     * Each listed clock that holds on one copy is run again on its windows narrowed to the ticks its run needed, and the two
     * runs are compared (event `repeat_check`). Off by default: it runs the clock again, which the generation does not.
     */
    repeat_check?: boolean;
}

/** What the checks with the copies kept of one clock for the log: whether it holds on one copy, whether its lanes were checked, and their facts */
export interface ClockLanesForLog {
    held: boolean;
    /** Whether the check of the shared lanes stopped with an error */
    not_checked: boolean;
    /** The facts of the lanes, where the check ran them (`SharedLaneJudgement.for_log`) */
    for_log: SharedLanesForLog | null;
}

/** The log being made: set while a generation that asked for one runs, as the run memo is */
let scope: Scope | undefined;

/** Whether a generation that asked for a log is running: where it is not, build no event and time nothing */
export function makerLogOn(): boolean {
    return scope !== undefined;
}

const now = (): number => (typeof performance === "undefined" ? Date.now() : performance.now());

/**
 * Runs `work` with the sink, then gives it the `seconds` event. Without a sink it runs `work` as it is. The log is not
 * nested: a generation inside another's `work` writes to the first.
 */
export function withMakerLog<T>(sink: MakerLogSink | undefined, work: () => T, options: MakerLogOptions = {},
    listedClocks?: (result: T) => readonly ClockAlternative[]): T {
    if (sink === undefined || scope !== undefined) return work();
    const own: Scope = { sink, started: now(), completed_clocks: new WeakMap(), makers: new Map(), checks: new Map(), lanes: new WeakMap(), one_copy: new WeakMap(), runs: new WeakMap(), takt: new WeakMap(),
        repeat_check: options.repeat_check === true };
    scope = own;
    let listed: readonly ClockAlternative[] = [];
    try {
        // The final result selects the swing pass and removes duplicate clocks.
        const result = withTickLedger(count => {
            sink(ticksEventOf(count));
            sink(shadowEventOf(count));
            const stage_ticks = stageTicksEventOf(count);
            if (stage_ticks !== undefined) sink(stage_ticks);
        }, work);
        listed = listedClocks?.(result) ?? [];
        return result;
    } finally {
        scope = undefined;
        const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
        const clocks = listed.map(clock => {
            const seconds = own.completed_clocks.get(clock.result) ?? own.completed_clocks.get(clock.result.clock_windows);
            return { id: clock.id, holds: clock.assessment.holds && clock.verdict !== "unstable",
                seconds: seconds === undefined ? null : round(seconds) };
        });
        sink({ event: "seconds", clocks, makers: Object.fromEntries([...own.makers].map(([maker, seconds]) => [maker, round(seconds)])),
            ...Object.fromEntries(SECONDS_KINDS.map(kind => [`${kind}_seconds`, round(own.checks.get(kind) ?? 0)])) });
    }
}

/** The run has finished making and checking a clock that can be listed. */
export function noteClockCompletion(clock: ClockAlternative): void {
    if (scope === undefined) return;
    const seconds = (now() - scope.started) / 1000;
    scope.completed_clocks.set(clock.result, seconds);
    scope.completed_clocks.set(clock.result.clock_windows, seconds);
}

/** Gives the sink an event, made only where there is one */
export function emitMakerLog(make: () => MakerLogEvent): void {
    scope?.sink(make());
}

/** Keeps what the checks with the copies found of a clock, by its result, for the events of the listed clocks; nothing where no log is on */
export function noteClockLanes(result: object, lanes: ClockLanesForLog): void {
    scope?.lanes.set(result, lanes);
}

/** What `noteClockLanes` kept of the clock with this result; undefined where nothing was kept */
export function clockLanesOf(result: object): ClockLanesForLog | undefined {
    return scope?.lanes.get(result);
}

/** Keeps what the log read of a run of one copy, by the wakeups a check counted on it (`AsBuiltStabilityCheck.wake_ups`); nothing where no log is on */
export function noteRunOfOneCopy(wake_ups: object, run: OneCopyForLog): void {
    scope?.one_copy.set(wake_ups, run);
}

/**
 * Keeps the Takt window room step's note by the clock's exported windows (`clock_windows`), including when
 * verified tightening carries it to a replacement. Does nothing when the log is off.
 */
export function noteTaktStep(clock_windows: object, note: TaktStepNote): void {
    scope?.takt.set(clock_windows, note);
}

/** What `noteTaktStep` kept of the clock with these windows; undefined where nothing was kept */
export function taktStepOf(clock_windows: object): TaktStepNote | undefined {
    return scope?.takt.get(clock_windows);
}

/** What `noteRunOfOneCopy` kept of the run whose wakeups these are; undefined where nothing was kept */
export function runOfOneCopyOf(wake_ups: object): OneCopyForLog | undefined {
    return scope?.one_copy.get(wake_ups);
}

/** Keeps how a clock made is run on one copy, by its result, for the repeat check; nothing where no log is on */
export function noteClockRun(result: object, run: ClockRunForLog): void {
    scope?.runs.set(result, run);
}

/** What `noteClockRun` kept of the clock with this result; undefined where nothing was kept */
export function clockRunOf(result: object): ClockRunForLog | undefined {
    return scope?.runs.get(result);
}

/** Whether the generation running asked for the repeat check */
export function repeatCheckOn(): boolean {
    return scope?.repeat_check === true;
}

/**
 * Runs `work` with the events it gives held back instead of given to the sink; the caller gives those it keeps (`emitMakerLog`).
 * Its seconds are counted as they would be. Without a log no event is built and none is held.
 */
export function heldMakerLog<T>(work: () => T): { value: T; events: MakerLogEvent[] } {
    const own = scope;
    const events: MakerLogEvent[] = [];
    if (own === undefined) return { value: work(), events };
    scope = { ...own, sink: event => { events.push(event); } };
    try {
        return { value: work(), events };
    } finally {
        scope = own;
    }
}

/**
 * Runs `work` as one maker of the generation running (a generation inside it: the region step's of a cut group): its seconds and
 * ticks go to `maker`, the makers inside it count to no slot of their own, and its events are held (`heldMakerLog`). The checks'
 * seconds are counted as they would be.
 */
export function heldAsOneMaker<T>(maker: string, work: () => T): { value: T; events: MakerLogEvent[] } {
    const own = scope;
    if (own === undefined) return { value: inStagedSlot(maker, work), events: [] };
    const started = now();
    try {
        return withTickMaker(maker, () => {
            scope = { ...own, makers: new Map() };
            try {
                return heldMakerLog(() => inStagedSlot(maker, work));
            } finally {
                scope = own;
            }
        }, { held: true });
    } finally {
        own.makers.set(maker, (own.makers.get(maker) ?? 0) + (now() - started) / 1000);
    }
}

/**
 * Runs `work` and counts its seconds to a maker, where a log is on. The ticks the work simulates are counted to the maker too
 * (`withTickMaker`, a ledger of its own: it does nothing where none is open).
 */
export function timedMaker<T>(maker: string, work: () => T): T {
    const own = scope;
    if (own === undefined) return withTickMaker(maker, () => inStagedSlot(maker, work));
    const started = now();
    try {
        return withTickMaker(maker, () => inStagedSlot(maker, work));
    } finally {
        own.makers.set(maker, (own.makers.get(maker) ?? 0) + (now() - started) / 1000);
    }
}

/**
 * Runs `work` and counts its seconds to a kind of check, where a log is on. The seconds of a check a maker asked for are in the maker's too.
 * A check that a generation shares between makers (the run memo) is counted where it was first made.
 */
export function timedCheck<T>(kind: MakerSecondsKind, work: () => T): T {
    const own = scope;
    if (own === undefined) return work();
    const started = now();
    try {
        return work();
    } finally {
        own.checks.set(kind, (own.checks.get(kind) ?? 0) + (now() - started) / 1000);
    }
}
