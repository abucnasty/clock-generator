import { verifiedCheck, type AsBuiltRun } from "../trial/trial-as-built";
import { planningPeriodOf, type PlanningConfig } from '../../config/planning-period';
import type { Config } from '../../config/schema';
import { isFluidSetpoint } from '../../config/setpoint-check';
import { OpenRange } from '../../data-types';
import { mod } from '../../data-types/fraction';
import type { Logger } from '../../common/logger';
import { laneHandRoomTicks, rotateRanges, type SerializableClockWindows } from '../clock/clock';
import type { InserterCounters } from '../wake-ups/inserter-counters';
import type { StockRecording } from '../wake-ups/machine-stock';
import { clockOfPlan, exportClock } from '../plan/unclocked-run';
import { unclockedRun } from '../plan/unclocked-run-build';
import { type BlueprintGenerationResult, type FractionalSwings, type GenerateClockOptions, withTrialWiring } from '../plan/unclocked-run-types';
import { canonicalKey } from '../plan/canonical-key';
import { costKey } from '../search';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { clockWindowsOf, type ClockWindow, type WindowRange } from '../run-log/timetable';
import type { PrescreenedBranchData, PrescreenedPassData, PrescreenedTightening, TightenSelectedInput } from './tighten-selected-task';
import { withTickPurpose } from '../run-log/tick-ledger';
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, runClockOnBuild } from '../trial/trial-core';
import { FREE_RUNNING_CHECK_TICKS } from '../trial/trial-long-run';
import { EntityRouteError } from '../clock/enable-control-router';
import { pushTo } from '../../common/group-by';
import { closeWindowMerges, deciderGroupsOf, keepsDeciderGroups, windowMap } from '../installation';
import { beltInputs, canCloseWindow, closingOccurrences, endsAt, hasLateOpenings, proposeTightenedWindows, rangesOf, withLateOpenings } from './tighten-verified-clock-proposals';
import { hasStockTheClockDoesNotSet } from '../wake-ups/wake-ups-from-starts';
import { ordinaryTightening, screenTightening, tighteningScreen, type KeepTightening } from '../search/ordinary/tightening';
import { marginMoves } from '../candidates/margin-shift';



interface TightenVerifiedClockInput {
    config: Config;
    selected: TightenSelectedInput;
    options: GenerateClockOptions;
    logger: Logger;
    recorded?: RecordedCapture;
    /** The windows the first pass started from: every edge moved since is proven against them (default: the selected windows) */
    original?: SerializableClockWindows;
    /** Cache for older requests that supply the untightened windows without their exported blueprint. */
    legacy_export?: { combinators: number | undefined };
    /** Takes or refuses a confirmed clock; `counted_before` are the counters of the clock the pass started from */
    accept?: (result: BlueprintGenerationResult, confirmed: RecordedCapture | undefined,
        counted_before: InserterCounters | undefined, uses_slice_three: boolean, skip_merge?: boolean) => boolean;
    /** Screen late openings (default: yes) */
    late_openings?: boolean;
    /** Told when the proposals hold late openings that could change what is screened */
    onLateOpenings?: () => void;
    /** Told of the run of the clock as built that this pass captured, when it captured one */
    onCapture?: (captured: RecordedCapture) => void;
    /** The clock this pass starts from holds a Slice 3 edit, so every clock of the pass counts as holding one */
    inherits_slice_three?: boolean;
    /** Keep the run of the cheapest screened clock, for a pass that starts from it */
    keeps_best_run?: boolean;
    /** Take only a clock with a proven long run, though the clock this pass starts from may have a sampled one */
    needs_proven_long_run?: boolean;
    /** Refuses a narrower clock that passed every other check of its screen */
    refuses?: (windows: SerializableClockWindows) => boolean;
    /** Exact screen and confirmation memo shared across the late-opening branches of one tightening search only */
    search_memo?: TightenSearchMemo;
}

type ScreenedMemoEntry =
    | { kind: "full"; run: AsBuiltRun; cost: number }
    | { kind: "failed" }
    | { kind: "discarded"; cost: number };

interface TightenSearchMemo {
    screens: Map<string, ScreenedMemoEntry>;
    confirms: Map<string, AsBuiltRun>;
}

function newTightenSearchMemo(): TightenSearchMemo {
    return { screens: new Map(), confirms: new Map() };
}


/** The signals a minute the deciders of these inserters send (the inserter part of `signalsPerMinuteOf`) */
export function inserterSignalsOf(groups: readonly (readonly string[])[], counters: InserterCounters): number {
    const switched_on = new Map(counters.inserters.map(it => [it.inserter_id, it.switch_ons_per_minute]));
    return groups.reduce((sum, ids) => sum + Math.max(0, ...ids.map(id => switched_on.get(id) ?? 0)), 0);
}


/** The stock and check of a run of the clock as built, which a later pass reads instead of capturing its own */
export interface RecordedCapture {
    stock: StockRecording;
    check: AsBuiltRun["check"];
}


/** A clock of a pass that was confirmed and taken */
interface ConfirmedClock {
    result: BlueprintGenerationResult;
    windows: SerializableClockWindows;
}


/** What a pass found with its screens. None of its clocks may be shown before `confirm` took it. */
interface ScreenedPass {
    /** The clock with the fewest wake-ups and the run of its screen, where the pass keeps it */
    best?: { windows: SerializableClockWindows; run: RecordedCapture; uses_slice_three: boolean };
    /** The fewest wake-ups, as a cost key, that a clock of the pass can have: those of its screen, or lowered by close-window merge */
    fewest_wake_ups: number;
    /** Same bound evaluated against a supplied `fewer_wake_ups_than` threshold */
    fewestFor: (target: number | undefined) => number;
    /** Structured-cloneable summary of this pass's screened checkpoints */
    prescreenedData: (target: number | undefined) => PrescreenedPassData;
    /** The counters of the clock the pass started from */
    counted_before: InserterCounters | undefined;
    /** Every clock that `confirm` gives has a proven long run */
    needs_proven_long_run: boolean;
    /** Confirms the clocks in order, fewest wake-ups first, and gives the first that `accept` takes */
    confirm: (accept: TightenVerifiedClockInput["accept"], fewer_wake_ups_than?: number,
        mayStartLaterPass?: (windows: SerializableClockWindows) => boolean) => ConfirmedClock | null;
}


/** Every phase of a period of up to twice the dozen, so a cut that holds from the dozen and fails another phase is not kept */
function screenPhasesOf(period: number): number {
    return period > AS_BUILT_START_PHASES && period <= 2 * AS_BUILT_START_PHASES ? period : AS_BUILT_START_PHASES;
}


function changedWindows(baseline: SerializableClockWindows, windows: SerializableClockWindows, period: number) {
    return Object.entries(windows).flatMap(([id, ranges]) => {
        if (ranges === baseline[id] || JSON.stringify(ranges) === JSON.stringify(baseline[id])) return [];
        const original = clockWindowsOf(baseline[id], period);
        const narrowed = clockWindowsOf(ranges, period);
        return [{ id, narrowed, changed: narrowed.filter(window =>
            !original.some(it => it.start === window.start && it.ticks === window.ticks)) }];
    });
}


/** Give each edge that moved one more tick of slack in the zero-wake proof. */
export function marginOf(baseline: SerializableClockWindows, windows: SerializableClockWindows, period: number): SerializableClockWindows | null {
    const margin = { ...windows };
    for (const { id, narrowed } of changedWindows(baseline, windows, period)) {
        const original = clockWindowsOf(baseline[id], period);
        const trimmed: ClockWindow[] = [];
        const hosts = new Set<ClockWindow>();
        for (const window of narrowed) {
            const host = original.find(it => mod(window.start - it.start, period) + window.ticks <= it.ticks);
            if (host === undefined || hosts.has(host)) return null;
            hosts.add(host);
            const open = Number(window.start !== host.start);
            const close = Number(endsAt(window, period) !== endsAt(host, period));
            const next = { start: mod(window.start + open, period), ticks: window.ticks - open - close };
            if (next.ticks <= 0) return null;
            trimmed.push(next);
        }
        const ranges = rangesOf(trimmed, period);
        if (ranges.length === 0 || clockWindowsOf(ranges, period).length !== narrowed.length) return null;
        margin[id] = ranges;
    }
    return margin;
}


export function editedGroupsHoldMargin(config: Config, windows: SerializableClockWindows, groups: readonly string[][],
    period: number, logger: Logger, swings: FractionalSwings): boolean {
    const baseline = windowMap(windows);
    for (const move of marginMoves(baseline, groups, (ranges, ticks) => OpenRange.reduceRanges(rotateRanges(ranges, period + ticks, period)))) {
        const holds = withTickPurpose("margin_check", () =>
            runClockOnBuild(config, move.windows, period, logger, { ...swings, factorio_states: false }).stability_check.holds);
        if (!holds) return false;
    }
    return true;
}


/** Rebuild a clock only after the narrower windows pass their own full confirmation. */
export function tightenVerifiedClock(input: TightenVerifiedClockInput): BlueprintGenerationResult | null {
    return tightenWithRetention(input, ordinaryTightening);
}

/** Retention can decline work early but cannot waive any trial, margin or export check. */
export function tightenWithRetention(input: TightenVerifiedClockInput, keep: KeepTightening): BlueprintGenerationResult | null {
    return screenPass(input, keep)?.confirm(input.accept)?.result ?? null;
}

/** Shared confirmation context for both live screened passes and prescreened checkpoints reused across workers. */
function confirmationContext({ config, selected, options, logger, original, legacy_export, search_memo }:
    Pick<TightenVerifiedClockInput, "config" | "selected" | "options" | "logger" | "original" | "legacy_export" | "search_memo">) {
    const { period, clock_windows } = selected;
    const proven = original ?? clock_windows;
    const screen_phases = screenPhasesOf(period);
    const swings: FractionalSwings = { fractional_swings: selected.fractional_swings, equal_output_shares: selected.equal_output_shares,
        exact_window_cycle: selected.exact_window_cycle };
    const planned: PlanningConfig = { ...config, overrides: { ...config.overrides, derive_clock_windows: false,
        ...(selected.finds_output_swings !== true && { terminal_swing_count: selected.used_terminal_swing_count }), lcm: planningPeriodOf(config) ?? selected.used_lcm } };
    const wired = new Set(selected.wired_inserters.map(id => `inserter:${id}`));
    const build = withTrialWiring(planned, () => wired, selected.unused_machines);
    const observed = selected.strategy.id === "moved_output_swing" || selected.strategy.id === "time_study_windows";
    const belt = beltInputs(config);
    const room = laneHandRoomTicks(createEntityRegistryFromConfig(config));
    const edgeIsSafe = (candidate: SerializableClockWindows, run: AsBuiltRun, empty: boolean): boolean => {
        const by_id = new Map(run.stock?.inserters.map(series => [series.inserter_id, series]));
        return changedWindows(proven, candidate, period).every(({ id, changed }) => {
            const belt_input = belt.has(id);
            if (!belt_input && !empty) return true;
            const series = by_id.get(id);
            if (series === undefined) return false;
            return [...closingOccurrences(series, changed, period, run.check).values()].every(list =>
                list.length > 0 && list.every(it => (!empty || it.series.held[it.off] === 0)
                    && (!belt_input || canCloseWindow(it.series, it.open, it.off, true, room.get(id) ?? 0))));
        });
    };
    // Deferring 112 start phases until after `accept` saves hundreds of thousands of ticks on long periods whose
    // disturbance/copies checks reject the tightened clock, while short periods (< 112 ticks) fail start phases cheaply first.
    const defer_full_phases = period >= FULL_CHECK_START_PHASES && selected.disturbance_trial !== null;
    let plan: ReturnType<typeof unclockedRun> | undefined;
    const buildClock = (windows: SerializableClockWindows, confirmation: AsBuiltRun, uses_slice_three: boolean) => {
        const { check } = confirmation;
        const clock = clockOfPlan(plan!, { lane_hand_room: "never" });
        const verified = { ...plan!, run: { ...plan!.run, stability_check: {
            ...plan!.run.stability_check, as_built: check, holds: check.holds,
        } } };
        let countBaseline: (() => number) | undefined;
        const made = exportClock(verified, clock, windowMap(windows), options, {
            histories: confirmation.result,
            left_open: new Map(Object.entries(selected.always_on_reasons ?? {})),
            fuel_hand_room_ticks: selected.fuel_hand_room_ticks,
            search: selected.search,
            derived_clock_windows: selected.derived_clock_windows,
            ...(uses_slice_three && legacy_export !== undefined && legacy_export.combinators === undefined && {
                count_baseline: { windows: () => windowMap(proven), receive: count => { countBaseline = count; } },
            }),
        });
        const exported_wiring = new Set(made.schedule.inserter_combinators.flatMap(it => it.inserter_ids));
        if (JSON.stringify(made.chest_drills ?? []) !== JSON.stringify(selected.chest_drills ?? [])
            || JSON.stringify(made.unplanned_inserter_clocks ?? {}) !== JSON.stringify(selected.unplanned_inserter_clocks ?? {})
            || Object.keys(windows).length !== Object.keys(made.clock_windows).length
            || Object.entries(windows).some(([id, ranges]) => JSON.stringify(ranges) !== JSON.stringify(made.clock_windows[id]))
            || exported_wiring.size !== wired.size || selected.wired_inserters.some(id => !exported_wiring.has(id))) return null;
        const result = { ...made, used_terminal_swing_count: selected.used_terminal_swing_count, belt: selected.belt,
            coordinated_sources: selected.coordinated_sources, region_layer: selected.region_layer,
            metered_takers: selected.metered_takers, round_robin_polling: selected.round_robin_polling,
            window_maker: selected.window_maker, pickups_from_entry: selected.pickups_from_entry,
            chest_drills: selected.chest_drills, always_on_reasons: selected.always_on_reasons,
            // the decisions of the steps that made the windows: the tightened clock keeps their shape (see `repeatClassesOf`)
            ...(selected.metered_input_windows && { metered_input_windows: selected.metered_input_windows }),
            ...(selected.metered_output_windows && { metered_output_windows: selected.metered_output_windows }),
            ...(selected.staggered_input_windows && { staggered_input_windows: selected.staggered_input_windows }),
            ...(selected.region_copies && { region_copies: selected.region_copies }) };
        const confirmed = confirmation.stock === undefined ? undefined : { stock: confirmation.stock, check };
        if (legacy_export !== undefined && countBaseline !== undefined) legacy_export.combinators = countBaseline();
        return { result, confirmed };
    };
    const confirmOne = (windows: SerializableClockWindows, screened: AsBuiltRun | undefined, baseline_cost: number,
        needs_proven_long_run: boolean, counted_before: InserterCounters | undefined, uses_slice_three: boolean,
        keep: KeepTightening, accept: TightenVerifiedClockInput["accept"]): ConfirmedClock | null => {
        const passes = (run: AsBuiltRun) => {
            const { check } = run;
            return check.holds && check.confirmation_cut === undefined && check.wake_ups !== undefined
                && (!needs_proven_long_run || check.long_run_proven === true)
                && keep(costKey(check.wake_ups), baseline_cost) && edgeIsSafe(windows, run, costKey(check.wake_ups) === 0);
        };
        let prior = screened;
        if (defer_full_phases && accept !== undefined) {
            prior ??= verifiedCheck("screen", build, windowMap(windows), period, logger, screen_phases, undefined, FREE_RUNNING_CHECK_TICKS,
                undefined, observed, "wake-ups", swings);
            if (!passes(prior)) return null;
            plan ??= unclockedRun(planned, { ...options, ...swings, logger });
            if (plan.run.duration.ticks !== period) return null;
            try {
                const preliminary = buildClock(windows, prior, uses_slice_three);
                if (preliminary === null) return null;
                if (accept(preliminary.result, preliminary.confirmed, counted_before, uses_slice_three, true) === false) return null;
            } catch (error) {
                if (error instanceof EntityRouteError) return null;
                throw error;
            }
        }
        const confirm_key = search_memo === undefined ? null : canonicalKey([
            "tighten-confirm", planned, selected.wired_inserters, selected.unused_machines ?? null, period, swings, observed,
            FULL_CHECK_START_PHASES, FREE_RUNNING_CHECK_TICKS, windows,
        ]);
        let confirmation = confirm_key === null ? undefined : search_memo?.confirms.get(confirm_key);
        if (confirmation === undefined) {
            confirmation = verifiedCheck("confirm", build, windowMap(windows), period, logger, FULL_CHECK_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS,
                prior === undefined ? undefined : { run: prior, long_run_ticks: FREE_RUNNING_CHECK_TICKS }, observed, "wake-ups", swings);
            if (confirm_key !== null) search_memo?.confirms.set(confirm_key, confirmation);
        }
        if (!passes(confirmation)) return null;
        plan ??= unclockedRun(planned, { ...options, ...swings, logger });
        if (plan.run.duration.ticks !== period) return null;
        try {
            const built = buildClock(windows, confirmation, uses_slice_three);
            if (built === null) return null;
            if (accept?.(built.result, built.confirmed, counted_before, uses_slice_three, false) !== false) return { result: built.result, windows };
        } catch (error) {
            if (!(error instanceof EntityRouteError)) throw error;
        }
        return null;
    };
    return { period, clock_windows, proven, screen_phases, swings, planned, wired, build, observed, edgeIsSafe, confirmOne };
}

/** Screens the narrower clocks of one pass and confirms none of them; null where no narrower clock screens well. */
function screenPass({ config, selected, options, logger, recorded, original, legacy_export, late_openings = true, onLateOpenings,
    onCapture, inherits_slice_three = false, keeps_best_run = false, refuses, search_memo,
    needs_proven_long_run: asked_for_proof = false }: Omit<TightenVerifiedClockInput, "accept">, keep: KeepTightening): ScreenedPass | null {
    const { period, clock_windows } = selected;
    if (!Number.isInteger(period) || period <= 0 || selected.wake_ups <= 0 || !selected.as_built_holds || isFluidSetpoint(config)) return null;
    const ctx = confirmationContext({ config, selected, options, logger, original, legacy_export, search_memo });
    const { proven, screen_phases, swings, planned, build, observed, edgeIsSafe, confirmOne } = ctx;
    const input = (windows: SerializableClockWindows, phases: number) =>
        [build, windowMap(windows), period, logger, phases, undefined, FREE_RUNNING_CHECK_TICKS, undefined, observed, "wake-ups", swings] as const;
    const capture = recorded ?? verifiedCheck("capture", ...input(clock_windows, 1), "long-run");
    if (capture.stock === undefined || !capture.check.holds) return null;
    if (recorded === undefined) onCapture?.({ stock: capture.stock, check: capture.check });
    const needs_proven_long_run = asked_for_proof || capture.check.long_run_proven === true;
    // a narrower clock keeps the deciders of the clock it starts from: two inserters that share one get the same windows
    const deciders = deciderGroupsOf(clock_windows, selected.wired_inserters, selected.unplanned_inserter_clocks);
    // Screening copies range references, so replacing an edit also drops its origin. Only confirmations need to read it.
    const slice_three = new WeakSet<WindowRange>();
    const proposed = proposeTightenedWindows({ config: planned, selected, stock: capture.stock, check: capture.check }, slice_three);
    if (hasLateOpenings(proposed)) onLateOpenings?.();
    const groups = withLateOpenings(proposed, late_openings);
    const baseline_cost = costKey(capture.check.wake_ups ?? { wake_ups_per_minute: selected.wake_ups });
    const holdsMargin = (candidate: SerializableClockWindows): boolean => {
        const by_ranges = new Map<string, string[]>();
        for (const { id } of changedWindows(proven, candidate, period)) {
            pushTo(by_ranges, JSON.stringify(candidate[id]), id);
        }
        return editedGroupsHoldMargin(build, candidate, [...by_ranges.values()], period, logger, swings);
    };
    /** The refusals that cost little and need only the long run */
    const passesCheapChecks = (candidate: SerializableClockWindows, run: AsBuiltRun, cost: number): boolean =>
        edgeIsSafe(candidate, run, cost === 0) && (cost !== 0 || marginOf(proven, candidate, period) !== null) && holdsMargin(candidate);
    // the runs of the cheapest screened clocks: more than one only on a tie
    const best_runs = new Map<SerializableClockWindows, { cost: number; run: RecordedCapture }>();
    const costs = new Map<SerializableClockWindows, number>();
    const screened_runs = new Map<SerializableClockWindows, AsBuiltRun>();
    const checkpoints = screenTightening(clock_windows, groups, baseline_cost, (candidate, below) => {
        if (!keepsDeciderGroups(deciders, deciderGroupsOf(candidate, selected.wired_inserters, selected.unplanned_inserter_clocks))) return null;
        const memo_key = search_memo === undefined ? null : canonicalKey([
            "tighten-screen", planned, selected.wired_inserters, selected.unused_machines ?? null, period, swings, observed,
            screen_phases, FREE_RUNNING_CHECK_TICKS, proven, clock_windows, candidate,
        ]);
        const cached = memo_key === null ? undefined : search_memo?.screens.get(memo_key);
        let run: AsBuiltRun | null;
        let cost: number;
        if (cached?.kind === "failed" || (cached?.kind === "discarded" && !keep(cached.cost, below))) return null;
        if (cached?.kind === "full") {
            if (!keep(cached.cost, below)) return null;
            run = cached.run;
            cost = cached.cost;
        } else {
            const discardOnCost = tighteningScreen(below, keep);
            let passed_cheap_checks = false;
            let discarded_cost: number | undefined;
            run = verifiedCheck("screen", ...input(candidate, screen_phases), (wakeups, long_run) => {
                discarded_cost = undefined;
                if (discardOnCost(wakeups)) {
                    discarded_cost = costKey({ wake_ups_per_minute: wakeups });
                    return true;
                }
                passed_cheap_checks = passesCheapChecks(candidate, long_run, costKey({ wake_ups_per_minute: wakeups }));
                return !passed_cheap_checks;
            });
            if (run === null) {
                if (memo_key !== null) {
                    search_memo?.screens.set(memo_key, discarded_cost !== undefined ? { kind: "discarded", cost: discarded_cost } : { kind: "failed" });
                }
                return null;
            }
            if (!run.check.holds || run.check.wake_ups === undefined) {
                if (memo_key !== null) search_memo?.screens.set(memo_key, { kind: "failed" });
                return null;
            }
            cost = costKey(run.check.wake_ups);
            if (!passed_cheap_checks && !passesCheapChecks(candidate, run, cost)) {
                if (memo_key !== null) search_memo?.screens.set(memo_key, { kind: "failed" });
                return null;
            }
            if (cost === 0) {
                const margin = marginOf(proven, candidate, period);
                if (margin === null) {
                    if (memo_key !== null) search_memo?.screens.set(memo_key, { kind: "failed" });
                    return null;
                }
                const proof = verifiedCheck("screen", ...input(margin, screen_phases));
                if (!proof.check.holds || proof.check.wake_ups?.wake_ups_per_minute !== 0 || !edgeIsSafe(margin, proof, false)) {
                    if (memo_key !== null) search_memo?.screens.set(memo_key, { kind: "failed" });
                    return null;
                }
            }
            if (refuses?.(candidate)) {
                if (memo_key !== null) search_memo?.screens.set(memo_key, { kind: "failed" });
                return null;
            }
            if (memo_key !== null) search_memo?.screens.set(memo_key, { kind: "full", run, cost });
            if (!keep(cost, below)) return null;
        }
        if (keeps_best_run && run.stock !== undefined && [...best_runs.values()].every(it => cost <= it.cost)) {
            for (const [windows, it] of best_runs) if (cost < it.cost) best_runs.delete(windows);
            best_runs.set(candidate, { cost, run: { stock: run.stock, check: run.check } });
        }
        costs.set(candidate, cost);
        screened_runs.set(candidate, run);
        return cost;
    }, keep);
    if (checkpoints.length === 0) return null;

    const merged_cost_cache = new Map<SerializableClockWindows, number>();
    const minCostFor = (windows: SerializableClockWindows, target: number | undefined): number => {
        const own = costs.get(windows)!;
        if (target === undefined || !keeps_best_run || own < target) return own;
        const cached = merged_cost_cache.get(windows);
        if (cached !== undefined) return cached;
        const merges = closeWindowMerges(windows, selected.wired_inserters);
        let bound = own;
        if (merges.length > 1) bound = 0;
        else if (merges.length === 1) {
            const trial = verifiedCheck("screen", ...input(merges[0], 1), "long-run");
            if (trial.check.holds && trial.check.wake_ups !== undefined) bound = Math.min(own, costKey(trial.check.wake_ups));
        }
        merged_cost_cache.set(windows, bound);
        return bound;
    };
    const fewestFor = (target: number | undefined) => Math.min(...checkpoints.map(it => minCostFor(it, target)));

    const usesSliceThree = (windows: SerializableClockWindows): boolean => inherits_slice_three
        || Object.values(windows).some(ranges => ranges.some(range => slice_three.has(range)));
    const confirm = (
        accept: TightenVerifiedClockInput["accept"],
        fewer_wake_ups_than = selected.fewer_wake_ups_than,
        mayStartLaterPass?: (windows: SerializableClockWindows) => boolean,
    ): ConfirmedClock | null => {
        for (const windows of checkpoints) {
            if (fewer_wake_ups_than !== undefined && keeps_best_run && !mayStartLaterPass?.(windows)
                && minCostFor(windows, fewer_wake_ups_than) >= fewer_wake_ups_than) continue;
            const taken = confirmOne(windows, screened_runs.get(windows), baseline_cost, needs_proven_long_run,
                capture.check.counters, accept !== undefined && usesSliceThree(windows), keep, accept);
            if (taken !== null) return taken;
        }
        return null;
    };
    const [cheapest] = checkpoints;
    const best = best_runs.get(cheapest);
    const fewest_wake_ups = fewestFor(selected.fewer_wake_ups_than);
    const prescreenedData = (target: number | undefined): PrescreenedPassData => ({
        checkpoints: checkpoints.map(windows => ({
            windows, min_cost: minCostFor(windows, target), uses_slice_three: usesSliceThree(windows),
        })),
        counted_before: capture.check.counters,
        needs_proven_long_run,
        ...(best !== undefined && {
            best_windows: cheapest,
            best_wake_ups: best.run.check.wake_ups?.wake_ups_per_minute ?? 0,
        }),
    });
    return { fewest_wake_ups, fewestFor, prescreenedData, counted_before: capture.check.counters, needs_proven_long_run, confirm,
        ...(best !== undefined && { best: { windows: cheapest, run: best.run, uses_slice_three: usesSliceThree(cheapest) } }) };
}


type AcceptTightening<T> = (result: BlueprintGenerationResult, selected: TightenSelectedInput,
    counted_before: InserterCounters | undefined, uses_slice_three: boolean, skip_merge?: boolean) => T | null;


/**
 * Tightens the selected clock in two passes (see `passesOf`). `acceptOf` takes or refuses each confirmed clock against the clock it is
 * given; `nextOf` gives the input of a pass that starts from an accepted clock (undefined: none).
 *
 * Late openings can win a first pass that the second can then only narrow, ending above the clock the passes reach without
 * them. So the passes run without late openings first; where some pass proposed late openings, they run again with them, from
 * the same capture, and the clock with fewer wake-ups is kept (on a tie, the one without).
 */
export function tightenInPasses<T>(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    acceptOf: AcceptTightening<T>,
    nextOf: (accepted: T) => TightenSelectedInput | undefined,
    shippedWakeUpsOf?: (accepted: T) => number | undefined): T | null {
    const wakeUpsOf = ({ value, wake_ups }: { value: T; wake_ups?: number }) => shippedWakeUpsOf?.(value) ?? nextOf(value)?.wake_ups ?? wake_ups ?? 0;
    const prescreened = input.selected.prescreened;
    if (prescreened !== undefined) {
        return confirmPrescreened(input, prescreened, acceptOf, nextOf, wakeUpsOf);
    }
    let late = false;
    let captured: RecordedCapture | undefined;
    const with_memo = { ...input, search_memo: newTightenSearchMemo() };
    const without = passesOf(with_memo, acceptOf, nextOf, { late_openings: false, onLateOpenings: () => { late = true; },
        onCapture: capture => { captured ??= capture; } });
    if (!late || (without !== null && wakeUpsOf(without) <= 0)) return without?.value ?? null;
    let with_late: { value: T; wake_ups?: number } | null = null;
    try {
        with_late = passesOf(with_memo, acceptOf, nextOf, { late_openings: true }, captured);
    } catch (error) {
        if (!(error instanceof EntityRouteError)) throw error;
    }
    if (without === null || with_late === null) return (without ?? with_late)?.value ?? null;
    return wakeUpsOf(with_late) < wakeUpsOf(without) ? with_late.value : without.value;
}

/**
 * Screens before Coordinated Sources and confirms only a 0-wakeup clock. When none reaches 0, returns plain JSON
 * `prescreened` checkpoints so a later tightening or displaced step confirms only qualifying checkpoints without re-screening.
 */
export function preTightenInPasses<T>(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    acceptOf: AcceptTightening<T>,
    nextOf: (accepted: T) => TightenSelectedInput | undefined,
    shippedWakeUpsOf?: (accepted: T) => number | undefined): { value: T | null; prescreened?: PrescreenedTightening } {
    if (hasStockTheClockDoesNotSet(createEntityRegistryFromConfig(input.config))) return { value: null };
    const wakeUpsOf = ({ value, wake_ups }: { value: T; wake_ups?: number }) => shippedWakeUpsOf?.(value) ?? nextOf(value)?.wake_ups ?? wake_ups ?? 0;
    let late = false;
    let captured: RecordedCapture | undefined;
    const with_memo = { ...input, search_memo: newTightenSearchMemo() };
    const without = screenBranch(with_memo, { late_openings: false, onLateOpenings: () => { late = true; },
        onCapture: capture => { captured ??= capture; } });
    const zero_without = without?.confirm(acceptOf, nextOf, 1) ?? null;
    if (zero_without !== null && wakeUpsOf(zero_without) <= 0) return { value: zero_without.value };
    let with_late: ScreenedBranch | null = null;
    if (late) {
        try {
            with_late = screenBranch(with_memo, { late_openings: true }, captured);
        } catch (error) {
            if (!(error instanceof EntityRouteError)) throw error;
        }
        const zero_with_late = with_late?.confirm(acceptOf, nextOf, 1) ?? null;
        if (zero_with_late !== null && wakeUpsOf(zero_with_late) <= 0) return { value: zero_with_late.value };
    }
    const without_data = without?.prescreenedData(1);
    const with_late_data = with_late?.prescreenedData(1);
    const costs = [without_data, with_late_data].flatMap(branch =>
        branch ? [...branch.first.checkpoints, ...(branch.second?.checkpoints ?? [])].map(it => it.min_cost) : []);
    return {
        value: null,
        prescreened: {
            fewest_wake_ups: costs.length === 0 ? null : Math.min(...costs),
            ...(without_data !== undefined && { without: without_data }),
            ...(with_late_data !== undefined && { with_late: with_late_data }),
        },
    };
}

interface ScreenedBranch {
    confirm: <T>(acceptOf: AcceptTightening<T>, nextOf: (accepted: T) => TightenSelectedInput | undefined,
        fewer_wake_ups_than: number | undefined) => { value: T; wake_ups?: number } | null;
    prescreenedData: (target: number | undefined) => PrescreenedBranchData;
}

/**
 * Screens the two passes of `tightenInPasses` with these late-opening settings and returns a confirmer and cacheable checkpoint data.
 *
 * The second pass starts from the cheapest clock the first one screened, so that only the last clock is confirmed and tried. That
 * clock is held to the selected clock on every count, since nothing else compared the first pass's clock with it, and it needs fewer
 * wake-ups than the first pass's clock. Where the second pass gives none, the clocks of the first are confirmed. If another of them
 * than the cheapest is taken, the second pass starts again from that one.
 *
 * With `fewer_wake_ups_than`, the whole branch is skipped when no checkpoint of either pass (or its single close-window merge via
 * `closeWindowMerges`) can have fewer wake-ups than the limit. With limit 95, if the first pass screens 100 (failing confirmation
 * with no second-pass proposal) and 110 (whose single close-window merge costs 120) and 110 would reach 90 in a later pass, that 90
 * is given up. Keeping this whole-branch cut avoids confirming and re-screening branches whose screened checkpoints and single merges
 * all sit at or above the limit. A clock whose wake-ups are the mean of several starts is not judged so.
 */
function screenBranch(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    late: Pick<TightenVerifiedClockInput, "late_openings" | "onLateOpenings" | "onCapture">,
    recorded?: RecordedCapture): ScreenedBranch | null {
    const { selected } = input;
    const screen = (from: TightenSelectedInput, run: RecordedCapture | undefined,
        settings: Pick<TightenVerifiedClockInput, "inherits_slice_three" | "keeps_best_run" | "needs_proven_long_run">) =>
        screenPass({ ...input, ...late, selected: from, recorded: run, original: selected.clock_windows, ...settings }, ordinaryTightening);
    const orNoRoute = <R>(work: () => R): R | null => {
        try {
            return work();
        } catch (error) {
            if (!(error instanceof EntityRouteError)) throw error;
            return null;
        }
    };
    // A clock whose wake-ups are the mean of several starts has no such count from its screen, so there the first pass is confirmed first.
    const keeps_best_run = !hasStockTheClockDoesNotSet(createEntityRegistryFromConfig(input.config));
    const first = screen(selected, recorded, { keeps_best_run });
    if (first === null) return null;
    const { best, needs_proven_long_run } = first;
    const wake_ups = best?.run.check.wake_ups?.wake_ups_per_minute ?? 0;
    const second = best !== undefined && wake_ups > 0
        ? orNoRoute(() => screen({ ...selected, clock_windows: best.windows, wake_ups }, best.run,
            { inherits_slice_three: best.uses_slice_three, needs_proven_long_run }))
        : null;
    return {
        confirm: <T>(acceptOf: AcceptTightening<T>, nextOf: (accepted: T) => TightenSelectedInput | undefined,
            fewer_wake_ups_than: number | undefined): { value: T; wake_ups?: number } | null => {
            const take = (pass: ScreenedPass, from: TightenSelectedInput, counted_before = pass.counted_before,
                mayStartLaterPass?: (windows: SerializableClockWindows) => boolean) => {
                let found: { value: T; wake_ups?: number; confirmed?: RecordedCapture; uses_slice_three: boolean } | undefined;
                const taken = pass.confirm((result, confirmed, _counted, uses_slice_three, skip_merge) => {
                    const value = acceptOf(result, from, counted_before, uses_slice_three, skip_merge);
                    if (value === null) return false;
                    if (skip_merge) return true;
                    found = { value, wake_ups: confirmed?.check.wake_ups?.wake_ups_per_minute, confirmed, uses_slice_three };
                    return true;
                }, fewer_wake_ups_than, mayStartLaterPass);
                return taken === null || found === undefined ? null : { ...found, windows: taken.windows };
            };
            const canWin = (pass: ScreenedPass) => fewer_wake_ups_than === undefined || pass.fewestFor(fewer_wake_ups_than) < fewer_wake_ups_than;
            if (best !== undefined && wake_ups > 0) {
                if (!canWin(first) && (second === null || !canWin(second))) return null;
                const last = second && orNoRoute(() => take(second, { ...selected, wake_ups }, first.counted_before));
                if (last !== null) return { value: last.value, wake_ups: last.wake_ups };
            } else if (keeps_best_run && !canWin(first)) return null;
            // In the first pass, skip a checkpoint above the limit only where no later pass can start from it (the cheapest already ran `second`).
            const taken = take(first, selected, first.counted_before, windows => windows !== best?.windows);
            if (taken === null) return null;
            const accepted = { value: taken.value, wake_ups: taken.wake_ups };
            if (taken.confirmed === undefined || taken.windows === best?.windows) return accepted;
            const next = nextOf(taken.value);
            if (next === undefined) return accepted;
            const last = orNoRoute(() => {
                const again = screen(next, taken.confirmed, { inherits_slice_three: taken.uses_slice_three, needs_proven_long_run });
                return again && take(again, next);
            });
            return last === null ? accepted : { value: last.value, wake_ups: last.wake_ups };
        },
        prescreenedData: (target: number | undefined): PrescreenedBranchData => ({
            first: first.prescreenedData(target),
            ...(second !== null && { second: second.prescreenedData(target) }),
        }),
    };
}

function confirmPrescreened<T>(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    prescreened: PrescreenedTightening,
    acceptOf: AcceptTightening<T>,
    nextOf: (accepted: T) => TightenSelectedInput | undefined,
    wakeUpsOf: (accepted: { value: T; wake_ups?: number }) => number): T | null {
    const target = input.selected.fewer_wake_ups_than;
    if (prescreened.fewest_wake_ups === null || (target !== undefined && prescreened.fewest_wake_ups >= target)) return null;
    const { selected } = input;
    const ctx = confirmationContext({ ...input, original: selected.clock_windows });
    const orNoRoute = <R>(work: () => R): R | null => {
        try {
            return work();
        } catch (error) {
            if (!(error instanceof EntityRouteError)) throw error;
            return null;
        }
    };
    const confirmBranch = (branch: PrescreenedBranchData | undefined, late_openings: boolean): { value: T; wake_ups?: number } | null => {
        if (branch === undefined) return null;
        const { first, second } = branch;
        const canWin = (pass: PrescreenedPassData) => target === undefined || pass.checkpoints.some(it => it.min_cost < target);
        const takeData = (pass: PrescreenedPassData, from: TightenSelectedInput, counted_before = pass.counted_before,
            mayStartLaterPass?: (windows: SerializableClockWindows) => boolean) => {
            const baseline_cost = costKey({ wake_ups_per_minute: from.wake_ups });
            for (const item of pass.checkpoints) {
                if (target !== undefined && !mayStartLaterPass?.(item.windows) && item.min_cost >= target) continue;
                let found: { value: T; wake_ups?: number; confirmed?: RecordedCapture; uses_slice_three: boolean } | undefined;
                const taken = ctx.confirmOne(item.windows, undefined, baseline_cost, pass.needs_proven_long_run,
                    counted_before, item.uses_slice_three, ordinaryTightening,
                    (result, confirmed, _counted, uses_slice_three, skip_merge) => {
                        const value = acceptOf(result, from, counted_before, uses_slice_three, skip_merge);
                        if (value === null) return false;
                        if (skip_merge) return true;
                        found = { value, wake_ups: confirmed?.check.wake_ups?.wake_ups_per_minute, confirmed, uses_slice_three };
                        return true;
                    });
                if (taken !== null && found !== undefined) return { ...found, windows: taken.windows };
            }
            return null;
        };
        const best_json = first.best_windows === undefined ? undefined : JSON.stringify(first.best_windows);
        // Same whole-branch cut as screenBranch; see its comment for the accepted loss.
        if (first.best_windows !== undefined && (first.best_wake_ups ?? 0) > 0) {
            if (!canWin(first) && (second === undefined || !canWin(second))) return null;
            const last = second && orNoRoute(() => takeData(second, { ...selected, wake_ups: first.best_wake_ups! }, first.counted_before));
            if (last !== null && last !== undefined) return { value: last.value, wake_ups: last.wake_ups };
        } else if (!canWin(first)) return null;
        const taken = takeData(first, selected, first.counted_before,
            windows => best_json === undefined || JSON.stringify(windows) !== best_json);
        if (taken === null) return null;
        const accepted = { value: taken.value, wake_ups: taken.wake_ups };
        if (taken.confirmed === undefined || (first.best_windows !== undefined && JSON.stringify(taken.windows) === JSON.stringify(first.best_windows))) return accepted;
        const next = nextOf(taken.value);
        if (next === undefined) return accepted;
        const last = orNoRoute(() => {
            const again = screenPass({ ...input, late_openings, selected: next, recorded: taken.confirmed, original: selected.clock_windows,
                inherits_slice_three: taken.uses_slice_three, needs_proven_long_run: first.needs_proven_long_run }, ordinaryTightening);
            if (again === null) return null;
            let found: { value: T; wake_ups?: number } | undefined;
            const confirmed = again.confirm((result, run, _counted, uses_slice_three, skip_merge) => {
                const value = acceptOf(result, next, again.counted_before, uses_slice_three, skip_merge);
                if (value === null) return false;
                if (skip_merge) return true;
                found = { value, wake_ups: run?.check.wake_ups?.wake_ups_per_minute };
                return true;
            }, target);
            return confirmed === null || found === undefined ? null : found;
        });
        return last === null ? accepted : { value: last.value, wake_ups: last.wake_ups };
    };
    const without = confirmBranch(prescreened.without, false);
    if (prescreened.with_late === undefined || (without !== null && wakeUpsOf(without) <= 0)) return without?.value ?? null;
    const with_late = orNoRoute(() => confirmBranch(prescreened.with_late, true));
    if (without === null || with_late === null) return (without ?? with_late)?.value ?? null;
    return wakeUpsOf(with_late) < wakeUpsOf(without) ? with_late.value : without.value;
}

function passesOf<T>(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    acceptOf: AcceptTightening<T>,
    nextOf: (accepted: T) => TightenSelectedInput | undefined,
    late: Pick<TightenVerifiedClockInput, "late_openings" | "onLateOpenings" | "onCapture">,
    recorded?: RecordedCapture): { value: T; wake_ups?: number } | null {
    return screenBranch(input, late, recorded)?.confirm(acceptOf, nextOf, input.selected.fewer_wake_ups_than) ?? null;
}
