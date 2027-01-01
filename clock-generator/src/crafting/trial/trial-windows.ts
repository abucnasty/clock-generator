import { completedAsBuiltCheck, verifiedCheck, type AsBuiltRun } from "./trial-as-built";
import type { ItemRef } from '../../data/item-ref';
import { pushTo } from '../../common/group-by';
import { windowCycleTicks, type WindowCycle } from '../../common/subtick-window-cycle';
import type { Config } from '../../config';
import { OpenRange } from '../../data-types';
import { mod } from '../../data-types/fraction';
import type { Logger } from '../../common/logger';
import type { StockRecording } from '../wake-ups/machine-stock';
import { withFindProductionTrial, withdrawFindCheck } from '../run-log/find-production-preview';
import { canonicalKey } from '../plan/canonical-key';
import { currentRunMemo } from '../plan/run-backend';
import { type TrialRun } from '../plan/unclocked-run-build';
import { positionStep, rotateRanges, withWindowsLengthened } from '../clock/clock';
import { windowRecords } from '../installation';
import { inLoopInserterWindows, loopInserterWindows, type OutOfLoopWindows } from '../candidates/loop-windows';
import { loopStockShortOf } from '../candidates/loop-stock-bound';
import { AS_BUILT_START_PHASES } from './trial-core';
import { trial_wiring, type BlueprintGenerationResult, type FractionalSwings, type TrialConfig } from '../plan/unclocked-run-types';
import { type AsBuiltStabilityCheck } from "../assessment";
import { FREE_RUNNING_CHECK_TICKS, LOOP_WINDOW_CHECK_TICKS } from './trial-long-run';

/** Ticks between two places tried for windows out of a loop placed one a hand (see `placedOutOfLoopWindows`) */
const OUT_OF_LOOP_PHASE_STEP_TICKS = 4;

/** Places in a row that have to pass before the windows out of a loop placed one a hand are put at the middle one */
const OUT_OF_LOOP_PHASE_RUN = 3;

/** Reused out-of-loop placement phases within one ghost-wakeup pass (`withReusedOutOfLoopPhases`). */
let reused_out_of_loop_phases: { phases: Map<string, number>; reused: boolean } | undefined;

export function withReusedOutOfLoopPhases<T>(work: (takeReused: () => boolean) => T): T {
    const consume = (state: { reused: boolean }) => () => {
        const used = state.reused;
        state.reused = false;
        return used;
    };
    if (reused_out_of_loop_phases !== undefined) return work(consume(reused_out_of_loop_phases));
    const state = { phases: new Map<string, number>(), reused: false };
    reused_out_of_loop_phases = state;
    try {
        return work(consume(state));
    } finally {
        reused_out_of_loop_phases = undefined;
    }
}

function proposalAt(proposal: Map<string, OutOfLoopWindows>, phase: number, window_cycle_ticks: number): Map<string, OutOfLoopWindows> {
    return new Map(Array.from(proposal, ([id, it]) =>
        [id, it.phase_slot === undefined ? it : { ...it, windows: OpenRange.reduceRanges(rotateRanges(it.windows, phase, window_cycle_ticks)) }] as const));
}

function withProposal(windows: Map<string, OpenRange[]>, placed: Map<string, OutOfLoopWindows>): Map<string, OpenRange[]> {
    const candidate = new Map(windows);
    for (const [id, it] of placed) {
        candidate.set(id, it.windows);
    }
    return candidate;
}

function outOfLoopReuseKey(
    config: TrialConfig,
    proposal: Map<string, OutOfLoopWindows>,
    window_cycle_ticks: number,
    start_phases: number,
    pickup_phase_cycles: boolean,
    swings: FractionalSwings,
): string | null {
    return canonicalKey([
        "out-of-loop-reuse",
        config,
        config[trial_wiring]?.memo_key,
        window_cycle_ticks,
        start_phases,
        pickup_phase_cycles,
        swings,
        Array.from(proposal, ([id, it]) => [id, it.phase_slot ?? null, it.windows.map(r => [r.start_inclusive, r.end_inclusive])]),
    ]);
}

function exactOutOfLoopPlaceKey(
    config: TrialConfig,
    windows: Map<string, OpenRange[]>,
    proposal: Map<string, OutOfLoopWindows>,
    window_cycle_ticks: number,
    start_phases: number,
    pickup_phase_cycles: boolean,
    swings: FractionalSwings,
): string | null {
    return canonicalKey([
        "out-of-loop-place",
        config,
        config[trial_wiring]?.memo_key,
        window_cycle_ticks,
        start_phases,
        pickup_phase_cycles,
        swings,
        Array.from(windows, ([id, ranges]) => [id, ranges.map(r => [r.start_inclusive, r.end_inclusive])]),
        Array.from(proposal, ([id, it]) => [id, it.phase_slot ?? null, it.windows.map(r => [r.start_inclusive, r.end_inclusive])]),
    ]);
}

/**
 * The windows out of a loop that `loopInserterWindows` places one a hand (`phase_slot`) are moved together over their
 * slot, OUT_OF_LOOP_PHASE_STEP_TICKS at a time from where they open, and the clock with them is checked at each place (the
 * clock-only check from `start_phases` start phases with its standard long run), until OUT_OF_LOOP_PHASE_RUN places in a
 * row pass: they are put at the middle one, so that a tick or a few either way still holds. Where no run is that long,
 * at the middle of the longest, the first of the longest. Where no place passes, or none of them is placed one a hand,
 * the proposal is returned as it is. On agricultural science's Time-Study clock of one output swing 9 and 10 pass with
 * their windows opening at ticks 0 to 14 and 42 to 54 of each 96 (tried 2 ticks apart; the other places fail the check, a
 * moved tick or a loss), so they open at tick 4.
 */
function placedOutOfLoopWindows(
    config: TrialConfig,
    windows: Map<string, OpenRange[]>,
    proposal: Map<string, OutOfLoopWindows>,
    window_cycle_ticks: number,
    start_phases: number,
    logger: Logger,
    pickup_phase_cycles: boolean,
    swings: FractionalSwings,
): { placed: Map<string, OutOfLoopWindows>; picked: number | null } {
    const slot = Math.max(0, ...Array.from(proposal.values(), it => it.phase_slot ?? 0));
    if (slot === 0) {
        return { placed: proposal, picked: null };
    }
    const at = (phase: number) => proposalAt(proposal, phase, window_cycle_ticks);
    const search = (): string | null => {
        const phases = Array.from({ length: Math.ceil(slot / OUT_OF_LOOP_PHASE_STEP_TICKS) }, (_, k) => k * OUT_OF_LOOP_PHASE_STEP_TICKS);
        const passesAt = (phase: number) => {
            const candidate = withProposal(windows, at(phase));
            const check = verifiedCheck("screen", config, candidate, window_cycle_ticks, logger, start_phases, undefined, FREE_RUNNING_CHECK_TICKS, undefined,
                pickup_phase_cycles, "hands", swings).check;
            return check.holds && check.failed_start_offset === undefined;
        };
        // in order, until OUT_OF_LOOP_PHASE_RUN places in a row pass: the middle one is the pick
        const started = Date.now();
        const passes: boolean[] = [];
        for (const phase of phases) {
            passes.push(passesAt(phase));
            if (passes.length >= OUT_OF_LOOP_PHASE_RUN && passes.slice(-OUT_OF_LOOP_PHASE_RUN).every(it => it)) break;
        }
        // else the longest run of places that pass, around the slot, the first of the longest
        let best: { from: number; length: number } | null = null;
        for (let from = 0; from < passes.length; from++) {
            const wraps = passes.length === phases.length && passes.some(it => !it);
            if (!passes[from] || (from > 0 || wraps) && passes[(from - 1 + passes.length) % passes.length]) continue;
            let length = 0;
            while (length < passes.length && passes[(from + length) % passes.length] && (wraps || from + length < passes.length)) length++;
            if (best === null || length > best.length) best = { from, length };
        }
        const picked = best === null ? null : phases[(best.from + Math.floor(best.length / 2)) % phases.length];
        logger.log(`Loop enable windows placed one a hand: of the places every ${OUT_OF_LOOP_PHASE_STEP_TICKS} ticks of ${slot} tried (${passes.length}, `
            + `${((Date.now() - started) / 1000).toFixed(1)} s), ` + (picked === null ? "none passes" : `${phases.filter((_, k) => passes[k]).join(", ")} pass; at ${picked}`));
        return picked === null ? null : String(picked);
    };
    const memo = currentRunMemo();
    const exact_key = memo === undefined ? null
        : exactOutOfLoopPlaceKey(config, windows, proposal, window_cycle_ticks, start_phases, pickup_phase_cycles, swings);
    const raw = memo === undefined || exact_key === null ? search() : memo.judgement(exact_key, search);
    const picked = raw === null ? null : Number(raw);
    return { placed: picked === null ? proposal : at(picked), picked };
}

/**
 * The windows of the inserters of a loop are an optimisation, kept when the build passes the same check with them as it
 * did without: the long run of the check just made (`run`) gives the output of every machine and the hands of every
 * inserter, so no other run is needed to make them. First the windows of the inserters that take out of a loop
 * (`loopInserterWindows`), kept where the check passes with them; then, unless `in_loop` is false, those of the
 * inserters of the loop itself (`inLoopInserterWindows`), kept where the check passes with them, the loop's machines hold
 * at least a craft's worth over the longest gap between their feeders' windows (`loopStockShortOf`), and the check still
 * passes with each set of identical windows of the loop's inserters and of those out of it moved a tick either way
 * (`loopWindowsMargin`). Returns the check with what was kept, the windows with theirs in, their ids and item names
 * (identical windows and items share one combinator, as the nutrient inserters of the egg biochambers do), or null when
 * there are none or none passes. Whether the clock with them gets back from a loss is judged where the clock is
 * assessed (see `runAlternativeOf`).
 */
export function trialWithLoopWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    run: { check: AsBuiltStabilityCheck; stock?: StockRecording },
    start_phases: number,
    logger: Logger,
    report?: (detail: string) => void,
    /** Judge each lane-phase start over its repeating cycle (see runAsBuiltCheck) */
    pickup_phase_cycles: boolean = false,
    /** Whether the inserters of the loop itself are given windows too */
    in_loop: boolean = true,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
    /** Caller-owned shortcuts: deferred start phases on `run`, or an upper bound on wake-ups the caller will keep */
    shortcuts?: {
        start_phases_deferred?: boolean;
        fewer_wake_ups_than?: number;
        onDiscard?: () => void;
    },
): {
    result: TrialRun;
    check: AsBuiltStabilityCheck;
    stock?: StockRecording;
    windows: Map<string, OpenRange[]>;
    loop_windows: NonNullable<BlueprintGenerationResult["loop_windows"]>;
    item_names: Map<string, ItemRef[]>;
} | null {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    if (typeof window_cycle !== "number") swings = { ...swings, exact_window_cycle: window_cycle };
    if (run.stock === undefined) {
        return null;
    }
    // a check that held is matched start phase for start phase; one that failed (tried as well, see
    // `checkedClock`) by the windows' own check holding from every start phase it runs
    const passesAsBefore = (check: AsBuiltStabilityCheck) => check.holds && check.failed_start_offset === undefined
        && (shortcuts?.start_phases_deferred === true || !run.check.holds || check.start_phases_checked === run.check.start_phases_checked);
    const checkOf = (candidate: Map<string, OpenRange[]>, what: string) => withFindProductionTrial(() => verifiedCheck("loop", config, candidate, window_cycle, logger, start_phases,
        (n, total) => report?.(`Checking the enable windows ${what}, clock start ${n}/${total}`), LOOP_WINDOW_CHECK_TICKS, undefined,
        pickup_phase_cycles, "wake-ups", swings));
    type KeptLoop = AsBuiltRun & { windows: Map<string, OpenRange[]>; item_names: Map<string, ItemRef[]>; in_loop_ids: string[] };
    const resultOf = (final: KeptLoop) => {
        const inserter_ids = Array.from(final.item_names.keys());
        return {
            result: final.result,
            check: final.check,
            stock: final.stock,
            windows: final.windows,
            loop_windows: {
                inserter_ids,
                window_count_without_loop_windows: inserter_ids.reduce((sum, id) => sum + (windows.get(id)?.length ?? 0), 0),
                ...(final.in_loop_ids.length > 0 && { in_loop_ids: final.in_loop_ids }),
            },
            item_names: final.item_names,
        };
    };
    const fewer_wake_ups_than = shortcuts?.fewer_wake_ups_than;
    const tryInLoop = (current: KeptLoop | null): { kind: "kept"; kept: KeptLoop } | { kind: "discarded" } | { kind: "none" } => {
        const base = current?.windows ?? windows;
        const own = inLoopInserterWindows(config, window_cycle_ticks, base, new Set(current?.item_names.keys() ?? []), run.stock!, logger);
        if (own.size === 0) return { kind: "none" };
        const with_own = new Map(base);
        for (const [inserter_id, it] of own) with_own.set(inserter_id, it.windows);
        const fallback = current ?? run;
        const fallback_can_win = fewer_wake_ups_than === undefined
            || (fallback.check.holds && (fallback.check.wake_ups?.wake_ups_per_minute ?? Infinity) < fewer_wake_ups_than);
        const own_run = fallback_can_win ? checkOf(with_own, "of the loop")
            : withFindProductionTrial(() => verifiedCheck("loop", config, with_own, window_cycle, logger, start_phases,
                (n, total) => report?.(`Checking the enable windows of the loop, clock start ${n}/${total}`), LOOP_WINDOW_CHECK_TICKS, undefined,
                pickup_phase_cycles, "wake-ups", swings, wakeups => wakeups >= fewer_wake_ups_than));
        if (own_run === null) return { kind: "discarded" };
        const why = !passesAsBefore(own_run.check) ? "the as-built check with them does not pass as without"
            : loopStockShortOf(config, windowRecords(with_own), window_cycle_ticks)
                ?? loopWindowsMargin(config, with_own, [...own.keys(), ...(current?.item_names.keys() ?? [])], window_cycle_ticks, logger, pickup_phase_cycles, swings, report);
        logger.log(`Loop enable windows of the loop's own inserters: ${why === null ? "kept" : `dropped, ${why}`}`);
        if (why !== null) return { kind: "none" };
        return {
            kind: "kept",
            kept: {
                ...own_run, windows: with_own, in_loop_ids: Array.from(own.keys()),
                item_names: new Map([...(current?.item_names ?? []), ...Array.from(own, ([inserter_id, it]) => [inserter_id, it.items] as const)]),
            },
        };
    };
    let kept: KeptLoop | null = null;
    const proposal = loopInserterWindows(config, window_cycle_ticks, run.stock, logger);
    const place_phases = Math.min(start_phases, AS_BUILT_START_PHASES);
    const slot = Math.max(0, ...Array.from(proposal.values(), it => it.phase_slot ?? 0));
    const memo = currentRunMemo();
    const exact_key = slot > 0 && memo !== undefined
        ? exactOutOfLoopPlaceKey(config, windows, proposal, window_cycle_ticks, place_phases, pickup_phase_cycles, swings)
        : null;
    const has_exact_memo = exact_key !== null && memo?.hasJudgement(exact_key) === true;
    const reuse_key = slot > 0 && reused_out_of_loop_phases !== undefined
        ? outOfLoopReuseKey(config, proposal, window_cycle_ticks, place_phases, pickup_phase_cycles, swings)
        : null;
    const hinted_phase = has_exact_memo || reuse_key === null ? undefined : reused_out_of_loop_phases?.phases.get(reuse_key);
    const run_can_win = fewer_wake_ups_than === undefined
        || (run.check.holds && (run.check.wake_ups?.wake_ups_per_minute ?? Infinity) < fewer_wake_ups_than);
    let hint_failed = false;
    let used_hint = false;
    if (hinted_phase !== undefined) {
        const hinted = proposalAt(proposal, hinted_phase, window_cycle_ticks);
        const hinted_windows = withProposal(windows, hinted);
        const item_names = new Map(Array.from(hinted, ([inserter_id, it]) => [inserter_id, it.items]));
        // When neither `run` nor a discarded `in_loop` can beat `fewer_wake_ups_than`, defer the reused phase's
        // shifted and moving-pickup starts until either `in_loop` accepts or `hinted_run` itself is completed.
        const defer_hint = in_loop && fewer_wake_ups_than !== undefined && !run_can_win;
        const hinted_run = defer_hint
            ? withFindProductionTrial(() => verifiedCheck("loop", config, hinted_windows, window_cycle, logger, start_phases,
                (n, total) => report?.(`Checking the enable windows out of the loop, clock start ${n}/${total}`), LOOP_WINDOW_CHECK_TICKS, undefined,
                pickup_phase_cycles, "wake-ups", swings, "long-run-before-pickups"))
            : checkOf(hinted_windows, "out of the loop");
        if (!defer_hint && passesAsBefore(hinted_run.check)) {
            logger.log(`Loop enable windows placed one a hand: reused at ${hinted_phase}`);
            logger.log("Loop enable windows: kept");
            kept = { ...hinted_run, windows: hinted_windows, in_loop_ids: [], item_names };
            used_hint = true;
        } else if (defer_hint && hinted_run.check.holds) {
            const hint_kept: KeptLoop = { ...hinted_run, windows: hinted_windows, in_loop_ids: [], item_names };
            const own_res = tryInLoop(hint_kept);
            if (own_res.kind === "kept") {
                logger.log(`Loop enable windows placed one a hand: reused at ${hinted_phase}`);
                logger.log("Loop enable windows: kept");
                reused_out_of_loop_phases!.reused = true;
                return resultOf(own_res.kept);
            }
            if (own_res.kind === "discarded") {
                withdrawFindCheck(hinted_run.check, "dropped");
                shortcuts?.onDiscard?.();
                return null;
            }
            const completed = withFindProductionTrial(() => completedAsBuiltCheck(config, hinted_windows, window_cycle_ticks, logger,
                hinted_run, start_phases, LOOP_WINDOW_CHECK_TICKS, swings, pickup_phase_cycles,
                (n, total) => report?.(`Checking the enable windows out of the loop, clock start ${n}/${total}`)));
            if (passesAsBefore(completed.check)) {
                logger.log(`Loop enable windows placed one a hand: reused at ${hinted_phase}`);
                logger.log("Loop enable windows: kept");
                reused_out_of_loop_phases!.reused = true;
                return resultOf({ ...completed, windows: hinted_windows, in_loop_ids: [], item_names });
            }
            withdrawFindCheck(completed.check, "dropped");
            hint_failed = true;
        } else {
            withdrawFindCheck(hinted_run.check, "dropped");
            hint_failed = true;
        }
    }
    if (kept === null && proposal.size > 0) {
        const { placed: out_of_loop, picked } = placedOutOfLoopWindows(config, windows, proposal,
            window_cycle_ticks, place_phases, logger, pickup_phase_cycles, swings);
        if (picked !== null && reuse_key !== null) {
            reused_out_of_loop_phases?.phases.set(reuse_key, picked);
        }
        if (hint_failed && (picked ?? 0) === hinted_phase) {
            logger.log("Loop enable windows: dropped, the as-built check with them does not pass as without");
        } else if (out_of_loop.size > 0) {
            const looped_windows = withProposal(windows, out_of_loop);
            const looped_run = checkOf(looped_windows, "out of the loop");
            const passes = passesAsBefore(looped_run.check);
            logger.log(`Loop enable windows: ${passes ? "kept" : "dropped, the as-built check with them does not pass as without"}`);
            if (passes) {
                kept = { ...looped_run, windows: looped_windows, in_loop_ids: [],
                    item_names: new Map(Array.from(out_of_loop, ([inserter_id, it]) => [inserter_id, it.items])) };
            }
        }
    }
    if (in_loop) {
        const own_res = tryInLoop(kept);
        if (own_res.kind === "discarded") {
            if (kept !== null) withdrawFindCheck(kept.check, "dropped");
            shortcuts?.onDiscard?.();
            return null;
        }
        if (own_res.kind === "kept") kept = own_res.kept;
    }
    if (kept !== null && used_hint && reused_out_of_loop_phases !== undefined) {
        reused_out_of_loop_phases.reused = true;
    }
    return kept === null ? null : resultOf(kept);
}

/**
 * The one-tick margin of the windows of a loop (`inserter_ids`, those of the loop's own inserters and of those out of
 * it): each set of identical windows among them is moved a tick earlier and a tick later, the others where they are,
 * and the build has to hold with it in the as-built check from AS_BUILT_START_PHASES start phases and its standard long
 * run. A window that is on all the window cycle is not moved. Null where every move holds; else the first that does not.
 */
export function loopWindowsMargin(
    config: TrialConfig,
    windows: Map<string, OpenRange[]>,
    inserter_ids: readonly string[],
    window_cycle_ticks: number,
    logger: Logger,
    pickup_phase_cycles: boolean = false,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
    /** Given a line before each move is checked: its number, of at most two a set of identical windows */
    report?: (detail: string) => void,
): string | null {
    // The wiring policy can resolve differently for each move, so key by its identity across the whole margin check.
    const memo = currentRunMemo();
    const key = memo === undefined ? null : canonicalKey([config, config[trial_wiring]?.memo_key, swings, window_cycle_ticks, pickup_phase_cycles, inserter_ids,
        Array.from(windows, ([id, ranges]) => [id, ranges.map(range => [range.start_inclusive, range.end_inclusive])])]);
    return memo === undefined || key === null ? marginOfLoopWindows(config, windows, inserter_ids, window_cycle_ticks, logger, pickup_phase_cycles, swings, report)
        : memo.judgement(key, () => marginOfLoopWindows(config, windows, inserter_ids, window_cycle_ticks, logger, pickup_phase_cycles, swings, report));
}

function marginOfLoopWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    inserter_ids: readonly string[],
    window_cycle_ticks: number,
    logger: Logger,
    pickup_phase_cycles: boolean,
    swings: FractionalSwings,
    report?: (detail: string) => void,
): string | null {
    const span = Number.isInteger(window_cycle_ticks) ? window_cycle_ticks : Math.ceil(window_cycle_ticks);
    const groups = new Map<string, string[]>();
    for (const id of inserter_ids) {
        const ranges = windows.get(id);
        if (ranges === undefined || ranges.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0) >= Math.floor(window_cycle_ticks)) {
            continue;
        }
        const key = ranges.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(",");
        pushTo(groups, key, id);
    }
    // the first move that does not hold ends the margin: the moves made are at most two a set of identical windows
    const most_moves = 2 * groups.size;
    let move = 0;
    for (const ids of groups.values()) {
        for (const ticks of [-1, 1]) {
            report?.(`Checking the loop's enable windows moved a tick, margin move ${++move} of at most ${most_moves}`);
            const moved = new Map(windows);
            for (const id of ids) {
                moved.set(id, OpenRange.reduceRanges(windows.get(id)!.flatMap(range => {
                    const first = mod(range.start_inclusive + ticks, span);
                    const last = first + range.end_inclusive - range.start_inclusive;
                    return last < span ? [OpenRange.from(first, last)] : [OpenRange.from(first, span - 1), OpenRange.from(0, last - span)];
                })));
            }
            const check = verifiedCheck("screen", config, moved, window_cycle_ticks, logger, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS,
                undefined, pickup_phase_cycles, "hands", swings).check;
            if (!check.holds || check.failed_start_offset !== undefined) {
                return `the enable windows of ${ids.join(", ")} do not hold moved ${ticks > 0 ? "+" : ""}${ticks} tick`;
            }
        }
    }
    return null;
}

export interface LaneHandRoomDecision {
    helps: boolean;
    /**
     * The check that decided for the room, with the exact windows it ran on: a caller checking the same windows
     * reuses it instead of running the identical check again (see checkedClock). Null when no check ran, or when
     * the room is left out.
     */
    verified: { windows: Map<string, OpenRange[]>; run: AsBuiltRun } | null;
}

/**
 * The room for one more hand (laneHandRoomTicks) lets a hand that starts late fill inside its window, but in a short
 * window cycle it can also leave time for a hand the plan does not have when the machine is not at its insertion
 * limit. `helps` is false only when the clock-only check passes without the room but not with it, or lands further
 * from the expected output with it; on a p/q-tick window cycle also whenever it passes without the room. The config is checked with `derive_clock_windows` off, which only
 * `generateClockForConfig` reads: the run is the same as on the config as given.
 */
export function laneHandRoomTrial(
    config: Config,
    windows: Map<string, OpenRange[]>,
    room: Map<string, number>,
    window_cycle_ticks: number,
    expected_output: number,
    logger: Logger,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): LaneHandRoomDecision {
    // a fractional window cycle with no subtick clock gets no room (withWindowsLengthened): nothing to decide
    if (Array.from(room.values()).every(ticks => ticks === 0) || positionStep(swings.exact_window_cycle ?? window_cycle_ticks) === null) {
        return { helps: true, verified: null };
    }
    const base_config: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const with_room_windows = withWindowsLengthened(windows, room, swings.exact_window_cycle ?? window_cycle_ticks);
    const check = (checked: Map<string, OpenRange[]>) => withFindProductionTrial(() => verifiedCheck("check", base_config, checked, window_cycle_ticks, logger, AS_BUILT_START_PHASES, undefined,
        FREE_RUNNING_CHECK_TICKS, undefined, false, "loop-windows", swings));
    // on a p/q-tick window cycle the room is added only where the clock does not hold without it: its windows were held
    // without it until the room could be added there, and each tick of it costs wakeups
    if (!Number.isInteger(window_cycle_ticks) && check(windows).check.holds) {
        return { helps: false, verified: null };
    }
    const with_room = check(with_room_windows);
    if (with_room.check.holds) {
        return { helps: true, verified: { windows: with_room_windows, run: with_room } };
    }
    const without_room = check(windows).check;
    logger.log(`Room for one hand: clock-only actual with=${with_room.check.actual_output_items} without=${without_room.actual_output_items} expected=${expected_output}`);
    if (without_room.holds) {
        return { helps: false, verified: null };
    }
    const helps = Math.abs(with_room.check.actual_output_items - expected_output) <= Math.abs(without_room.actual_output_items - expected_output);
    return { helps, verified: helps ? { windows: with_room_windows, run: with_room } : null };
}
