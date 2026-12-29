import { verifiedCheck, type AsBuiltRun } from "../trial/trial-as-built";
import { planningPeriodOf, type PlanningConfig } from '../../config/planning-period';
import type { Config } from '../../config/schema';
import { isFluidSetpoint } from '../../config/setpoint-check';
import { OpenRange } from '../../data-types';
import type { Logger } from '../../common/logger';
import { laneHandRoomTicks, rotateRanges, type SerializableClockWindows } from '../clock/clock';
import type { InserterCounters } from '../wake-ups/inserter-counters';
import type { StockRecording } from '../wake-ups/machine-stock';
import { clockOfPlan, exportClock } from '../plan/unclocked-run';
import { unclockedRun } from '../plan/unclocked-run-build';
import { type BlueprintGenerationResult, type FractionalSwings, type GenerateClockOptions, withTrialWiring } from '../plan/unclocked-run-types';
import { costKey } from '../search';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { clockWindowsOf, type ClockWindow, type WindowRange } from '../run-log/timetable';
import type { TightenSelectedInput } from './tighten-selected-task';
import { withTickPurpose } from '../run-log/tick-ledger';
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, runClockOnBuild } from '../trial/trial-core';
import { FREE_RUNNING_CHECK_TICKS } from '../trial/trial-long-run';
import { EntityRouteError } from '../clock/enable-control-router';
import { deciderGroupsOf, hasCloseWindows, keepsDeciderGroups, windowMap } from '../installation';
import { beltInputs, canCloseWindow, closingOccurrences, endsAt, hasLateOpenings, mod, proposeTightenedWindows, rangesOf, withLateOpenings } from './tighten-verified-clock-proposals';
import { hasStockTheClockDoesNotSet } from '../wake-ups/wake-ups-from-starts';
import { ordinaryTightening, screenTightening, tighteningScreen, type KeepTightening } from '../search/ordinary/tightening';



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
        counted_before: InserterCounters | undefined, uses_slice_three: boolean) => boolean;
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
    /** The fewest wake-ups, as a cost key, that a clock of the pass can have: those of its screen, or 0 where a merge of close windows may lower them */
    fewest_wake_ups: number;
    /** The counters of the clock the pass started from */
    counted_before: InserterCounters | undefined;
    /** Every clock that `confirm` gives has a proven long run */
    needs_proven_long_run: boolean;
    /** Confirms the clocks in order, fewest wake-ups first, and gives the first that `accept` takes */
    confirm: (accept: TightenVerifiedClockInput["accept"]) => ConfirmedClock | null;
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
    return groups.every(ids => [-1, 1].every(shift => {
        const moved = new Map(baseline);
        for (const id of ids) {
            moved.set(id, OpenRange.reduceRanges(rotateRanges(baseline.get(id)!, period + shift, period)));
        }
        return withTickPurpose("margin_check", () =>
            runClockOnBuild(config, moved, period, logger, { ...swings, factorio_states: false }).stability_check.holds);
    }));
}


/** Rebuild a clock only after the narrower windows pass their own full confirmation. */
export function tightenVerifiedClock(input: TightenVerifiedClockInput): BlueprintGenerationResult | null {
    return tightenWithRetention(input, ordinaryTightening);
}

/** Retention can decline work early but cannot waive any trial, margin or export check. */
export function tightenWithRetention(input: TightenVerifiedClockInput, keep: KeepTightening): BlueprintGenerationResult | null {
    return screenPass(input, keep)?.confirm(input.accept)?.result ?? null;
}

/** Screens the narrower clocks of one pass and confirms none of them; null where no narrower clock screens well. */
function screenPass({ config, selected, options, logger, recorded, original, legacy_export, late_openings = true, onLateOpenings,
    onCapture, inherits_slice_three = false, keeps_best_run = false, refuses,
    needs_proven_long_run: asked_for_proof = false }: Omit<TightenVerifiedClockInput, "accept">, keep: KeepTightening): ScreenedPass | null {
    const { period, clock_windows } = selected;
    const proven = original ?? clock_windows;
    const screen_phases = screenPhasesOf(period);
    if (!Number.isInteger(period) || period <= 0 || selected.wake_ups <= 0 || !selected.as_built_holds || isFluidSetpoint(config)) return null;
    const swings = { fractional_swings: selected.fractional_swings, equal_output_shares: selected.equal_output_shares,
        exact_window_cycle: selected.exact_window_cycle };
    const planned: PlanningConfig = { ...config, overrides: { ...config.overrides, derive_clock_windows: false,
        terminal_swing_count: selected.used_terminal_swing_count,
        lcm: selected.secondary_planning?.effective_lcm ?? planningPeriodOf(config) ?? selected.used_lcm } };
    const wired = new Set(selected.wired_inserters.map(id => `inserter:${id}`));
    const build = withTrialWiring(planned, () => wired, selected.unused_machines);
    const observed = selected.strategy.id === "moved_output_swing" || selected.strategy.id === "time_study_windows";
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
    const holdsMargin = (candidate: SerializableClockWindows): boolean => {
        const by_ranges = new Map<string, string[]>();
        for (const { id } of changedWindows(proven, candidate, period)) {
            const key = JSON.stringify(candidate[id]);
            const ids = by_ranges.get(key) ?? [];
            ids.push(id);
            by_ranges.set(key, ids);
        }
        return editedGroupsHoldMargin(build, candidate, [...by_ranges.values()], period, logger, swings);
    };
    /** The refusals that cost little and need only the long run */
    const passesCheapChecks = (candidate: SerializableClockWindows, run: AsBuiltRun, cost: number): boolean =>
        edgeIsSafe(candidate, run, cost === 0) && (cost !== 0 || marginOf(proven, candidate, period) !== null) && holdsMargin(candidate);
    // the runs of the cheapest screened clocks: more than one only on a tie
    const best_runs = new Map<SerializableClockWindows, { cost: number; run: RecordedCapture }>();
    const costs = new Map<SerializableClockWindows, number>();
    const checkpoints = screenTightening(clock_windows, groups, baseline_cost, (candidate, below) => {
        if (!keepsDeciderGroups(deciders, deciderGroupsOf(candidate, selected.wired_inserters, selected.unplanned_inserter_clocks))) return null;
        const discardOnCost = tighteningScreen(below, keep);
        let passed_cheap_checks = false;
        const run = verifiedCheck("screen", ...input(candidate, screen_phases), (wakeups, long_run) => {
            if (discardOnCost(wakeups)) return true;
            passed_cheap_checks = passesCheapChecks(candidate, long_run, costKey({ wake_ups_per_minute: wakeups }));
            return !passed_cheap_checks;
        });
        if (!run?.check.holds || run.check.wake_ups === undefined) return null;
        const cost = costKey(run.check.wake_ups);
        if (!keep(cost, below) || !(passed_cheap_checks || passesCheapChecks(candidate, run, cost))) return null;
        if (cost === 0) {
            const margin = marginOf(proven, candidate, period);
            if (margin === null) return null;
            const proof = verifiedCheck("screen", ...input(margin, screen_phases));
            if (!proof.check.holds || proof.check.wake_ups?.wake_ups_per_minute !== 0 || !edgeIsSafe(margin, proof, false)) return null;
        }
        if (refuses?.(candidate)) return null;
        if (keeps_best_run && run.stock !== undefined && [...best_runs.values()].every(it => cost <= it.cost)) {
            for (const [windows, it] of best_runs) if (cost < it.cost) best_runs.delete(windows);
            best_runs.set(candidate, { cost, run: { stock: run.stock, check: run.check } });
        }
        costs.set(candidate, cost);
        return cost;
    }, keep);
    if (checkpoints.length === 0) return null;

    const usesSliceThree = (windows: SerializableClockWindows): boolean => inherits_slice_three
        || Object.values(windows).some(ranges => ranges.some(range => slice_three.has(range)));
    let plan: ReturnType<typeof unclockedRun> | undefined;
    const confirm = (accept: TightenVerifiedClockInput["accept"]): ConfirmedClock | null => {
        for (const windows of checkpoints) {
            const confirmation = verifiedCheck("confirm", ...input(windows, FULL_CHECK_START_PHASES));
            const { check } = confirmation;
            if (!check.holds || check.confirmation_cut !== undefined || check.wake_ups === undefined
                || (needs_proven_long_run && check.long_run_proven !== true)
                || !keep(costKey(check.wake_ups), baseline_cost) || !edgeIsSafe(windows, confirmation, costKey(check.wake_ups) === 0)) continue;
            plan ??= unclockedRun(planned, { ...options, ...swings, logger });
            if (plan.run.duration.ticks !== period) return null;

            try {
                const clock = clockOfPlan(plan, { lane_hand_room: "never" });
                const verified = { ...plan, run: { ...plan.run, stability_check: {
                    ...plan.run.stability_check, as_built: check, holds: check.holds,
                } } };
                const uses_slice_three = accept !== undefined && usesSliceThree(windows);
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
                    || exported_wiring.size !== wired.size || selected.wired_inserters.some(id => !exported_wiring.has(id))) continue;
                const result = { ...made, used_terminal_swing_count: selected.used_terminal_swing_count, belt: selected.belt,
                    coordinated_sources: selected.coordinated_sources, region_layer: selected.region_layer,
                    metered_takers: selected.metered_takers, round_robin_polling: selected.round_robin_polling,
                    window_maker: selected.window_maker, pickups_from_entry: selected.pickups_from_entry,
                    chest_drills: selected.chest_drills, always_on_reasons: selected.always_on_reasons,
                    // the checks after this one plan the build on the period that this names
                    ...(selected.secondary_planning && { secondary_planning: selected.secondary_planning }),
                    // the decisions of the steps that made the windows: the tightened clock keeps their shape (see `repeatClassesOf`)
                    ...(selected.metered_input_windows && { metered_input_windows: selected.metered_input_windows }),
                    ...(selected.metered_output_windows && { metered_output_windows: selected.metered_output_windows }),
                    ...(selected.staggered_input_windows && { staggered_input_windows: selected.staggered_input_windows }),
                    ...(selected.region_copies && { region_copies: selected.region_copies }) };
                const confirmed = confirmation.stock === undefined ? undefined : { stock: confirmation.stock, check };
                if (legacy_export !== undefined && countBaseline !== undefined) legacy_export.combinators = countBaseline();
                if (accept?.(result, confirmed, capture.check.counters, uses_slice_three) !== false) return { result, windows };
            } catch (error) {
                if (!(error instanceof EntityRouteError)) throw error;
            }
        }
        return null;
    };
    const [cheapest] = checkpoints;
    const best = best_runs.get(cheapest);
    const fewest_wake_ups = checkpoints.some(it => hasCloseWindows(it, selected.wired_inserters)) ? 0 : costs.get(cheapest)!;
    return { fewest_wake_ups, counted_before: capture.check.counters, needs_proven_long_run, confirm,
        ...(best !== undefined && { best: { windows: cheapest, run: best.run, uses_slice_three: usesSliceThree(cheapest) } }) };
}


type AcceptTightening<T> = (result: BlueprintGenerationResult, selected: TightenSelectedInput,
    counted_before: InserterCounters | undefined, uses_slice_three: boolean) => T | null;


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
    let late = false;
    let captured: RecordedCapture | undefined;
    const without = passesOf(input, acceptOf, nextOf, { late_openings: false, onLateOpenings: () => { late = true; },
        onCapture: capture => { captured ??= capture; } });
    if (!late) return without?.value ?? null;
    let with_late: { value: T; wake_ups?: number } | null = null;
    try {
        with_late = passesOf(input, acceptOf, nextOf, { late_openings: true }, captured);
    } catch (error) {
        if (!(error instanceof EntityRouteError)) throw error;
    }
    if (without === null || with_late === null) return (without ?? with_late)?.value ?? null;
    const wakeUpsOf = ({ value, wake_ups }: { value: T; wake_ups?: number }) => shippedWakeUpsOf?.(value) ?? nextOf(value)?.wake_ups ?? wake_ups ?? 0;
    return wakeUpsOf(with_late) < wakeUpsOf(without) ? with_late.value : without.value;
}


/**
 * The passes of `tightenInPasses` with these late-opening settings: the clock accepted last and its confirmed wake-ups.
 *
 * The second pass starts from the cheapest clock the first one screened, so that only the last clock is confirmed and tried. That
 * clock is held to the selected clock on every count, since nothing else compared the first pass's clock with it, and it needs fewer
 * wake-ups than the first pass's clock. Where the second pass gives none, the clocks of the first are confirmed. If another of them
 * than the cheapest is taken, the second pass starts again from that one.
 *
 * With `fewer_wake_ups_than`, nothing is confirmed where no clock of either pass can have fewer. This gives up a clock that only a
 * second pass from another clock than the cheapest would reach. A clock whose wake-ups are the mean of several starts is not judged so.
 */
function passesOf<T>(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    acceptOf: AcceptTightening<T>,
    nextOf: (accepted: T) => TightenSelectedInput | undefined,
    late: Pick<TightenVerifiedClockInput, "late_openings" | "onLateOpenings" | "onCapture">,
    recorded?: RecordedCapture): { value: T; wake_ups?: number } | null {
    const { selected } = input;
    const screen = (from: TightenSelectedInput, run: RecordedCapture | undefined,
        settings: Pick<TightenVerifiedClockInput, "inherits_slice_three" | "keeps_best_run" | "needs_proven_long_run">) =>
        screenPass({ ...input, ...late, selected: from, recorded: run, original: selected.clock_windows, ...settings }, ordinaryTightening);
    const take = (pass: ScreenedPass, from: TightenSelectedInput, counted_before = pass.counted_before) => {
        let found: { value: T; wake_ups?: number; confirmed?: RecordedCapture; uses_slice_three: boolean } | undefined;
        const taken = pass.confirm((result, confirmed, _counted, uses_slice_three) => {
            const value = acceptOf(result, from, counted_before, uses_slice_three);
            if (value === null) return false;
            found = { value, wake_ups: confirmed?.check.wake_ups?.wake_ups_per_minute, confirmed, uses_slice_three };
            return true;
        });
        return taken === null || found === undefined ? null : { ...found, windows: taken.windows };
    };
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
    // the proof of the selected clock's long run, which the clock a later pass starts from may lack
    const { best, needs_proven_long_run } = first;
    const canWin = (pass: ScreenedPass) => selected.fewer_wake_ups_than === undefined || pass.fewest_wake_ups < selected.fewer_wake_ups_than;
    let hopeless = false;
    const wake_ups = best?.run.check.wake_ups?.wake_ups_per_minute ?? 0;
    if (best !== undefined && wake_ups > 0) {
        const last = orNoRoute(() => {
            const second = screen({ ...selected, clock_windows: best.windows, wake_ups }, best.run, { inherits_slice_three: best.uses_slice_three, needs_proven_long_run });
            hopeless = !canWin(first) && (second === null || !canWin(second));
            return hopeless ? null : second && take(second, { ...selected, wake_ups }, first.counted_before);
        });
        if (hopeless) return null;
        if (last !== null) return { value: last.value, wake_ups: last.wake_ups };
    }
    const taken = take(first, selected);
    if (taken === null) return null;
    const accepted = { value: taken.value, wake_ups: taken.wake_ups };
    if (taken.confirmed === undefined || taken.windows === best?.windows) return accepted;
    const next = nextOf(taken.value);
    if (next === undefined) return accepted;
    const last = orNoRoute(() => {
        const second = screen(next, taken.confirmed, { inherits_slice_three: taken.uses_slice_three, needs_proven_long_run });
        return second && take(second, next);
    });
    return last === null ? accepted : { value: last.value, wake_ups: last.wake_ups };
}
