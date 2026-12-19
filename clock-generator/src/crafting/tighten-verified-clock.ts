import { verifiedCheck } from "./trial-as-built";
import { planningPeriodOf, type PlanningConfig } from '../config/planning-period';
import type { Config } from '../config/schema';
import { isFluidSetpoint } from '../config/setpoint-check';
import { OpenRange } from '../data-types';
import type { Logger } from '../common/logger';
import { laneHandRoomTicks, rotateRanges, type SerializableClockWindows } from './clock';
import type { InserterCounters } from './inserter-counters';
import type { StockRecording } from './machine-stock';
import { clockOfPlan, exportClock, unclockedRun, type BlueprintGenerationResult, type FractionalSwings, type GenerateClockOptions } from './plan/unclocked-run';
import { costKey } from './rank';
import { createEntityRegistryFromConfig } from './sequence/config-registry';
import { clockWindowsOf, type ClockWindow, type WindowRange } from './timetable';
import type { TightenSelectedInput } from './tighten-selected-task';
import { withTickPurpose } from './tick-ledger';
import { AS_BUILT_START_PHASES, FREE_RUNNING_CHECK_TICKS, FULL_CHECK_START_PHASES, runClockOnBuild, withTrialWiring, type AsBuiltRun } from './trial';
import { EntityRouteError } from './enable-control-router';
import { MAX_TIGHTEN_CONFIRMS, MAX_TIGHTEN_PASSES, beltInputs, canCloseWindow, closingOccurrences, endsAt, hasLateOpenings, mod, proposeTightenedWindows, rangesOf, toMap, withLateOpenings } from './tighten-verified-clock-proposals';
import type { TighteningGroupProposal } from './tighten-verified-clock-proposals';

export { MAX_TIGHTEN_CONFIRMS, MAX_TIGHTEN_PASSES, canCloseWindow, hasLateOpenings, proposeTightenedWindows, repeatClassesOf, withLateOpenings } from './tighten-verified-clock-proposals';
export type { TighteningGroupProposal } from './tighten-verified-clock-proposals';

/**
 * Try whole-clock and whole-group edits before ungrouping the groups that did not improve. When that leaves wake-ups and two or
 * more groups have late openings, sweep again from the selected clock with the late openings first.
 */
export function screenTightening(baseline: SerializableClockWindows, groups: readonly TighteningGroupProposal[],
    baseline_cost: number, screen: (windows: SerializableClockWindows, below: number) => number | null): SerializableClockWindows[] {
    const branch = (batch: readonly TighteningGroupProposal[], usual: boolean) => {
        let best = baseline;
        let cost = baseline_cost;
        const checkpoints: { windows: SerializableClockWindows; cost: number }[] = [];
        let first_single: SerializableClockWindows | undefined;
        const seen = new Set<string>();
        const tryGroups = (edits: readonly TighteningGroupProposal[], depth: number): boolean => {
            const candidate = { ...best };
            for (const { ids, cands, replace } of edits) for (const id of ids) {
                const ranges = cands[depth];
                candidate[id] = replace === undefined ? ranges : [
                    ...candidate[id].filter(range => !replace.some(it => range.start === it.start && range.end === it.end)), ...ranges,
                ].sort((a, b) => a.start - b.start);
            }
            const key = JSON.stringify(candidate);
            if (seen.has(key)) return false;
            seen.add(key);
            const found = screen(candidate, cost);
            if (found === null || found >= cost) return false;
            best = candidate;
            cost = found;
            checkpoints.push({ windows: candidate, cost });
            if (edits.length === 1) first_single ??= candidate;
            return true;
        };
        const sweep = (edits: readonly TighteningGroupProposal[], continue_after_improvement: boolean) => {
            const improved = new Set<TighteningGroupProposal>();
            const depths = Math.max(0, ...edits.map(group => group.cands.length));
            for (let depth = 0; depth < depths && cost > 0; depth++) {
                for (const group of edits) {
                    if (cost === 0) break;
                    if (group.cands.length > depth && (continue_after_improvement || !improved.has(group)) && tryGroups([group], depth)) {
                        improved.add(group);
                    }
                }
            }
            return improved;
        };
        let joint: (typeof checkpoints)[number] | undefined;
        if (usual && batch.length > 1 && batch.every(group => group.cands.length > 0) && tryGroups(batch, 0)) {
            // Keep independent edits available for confirmation even when the combined edit screens well.
            joint = checkpoints.pop();
            best = baseline;
            cost = baseline_cost;
        }
        const improved = sweep(batch, true);
        if (usual) {
            // Per-window edits first; a group's per-inserter edits only where neither its whole-group nor a per-window edit improved.
            const pending = batch.filter(group => !improved.has(group));
            const window_wins = sweep(pending.flatMap(group =>
                group.fallback?.filter(it => it.replace !== undefined && !it.after_usual) ?? []), false);
            const remaining = pending.filter(group => !group.fallback?.some(it => window_wins.has(it)));
            const repeat_wins = sweep(remaining.flatMap(group => group.fallback?.filter(it => it.after_usual) ?? []), false);
            sweep(remaining.flatMap(group => group.fallback?.some(it => repeat_wins.has(it))
                ? [] : group.fallback?.filter(it => it.replace === undefined) ?? []), false);
        }
        return { cost, checkpoints, first_single, joint };
    };
    const usual = branch(groups, true);
    const late = groups.filter(group => group.late_open_cands !== undefined && group.late_open_cands.length > 0);
    if (usual.cost === 0 || late.length < 2) {
        const ranked = usual.checkpoints.slice(-2).reverse();
        if (usual.joint !== undefined) ranked.push(usual.joint);
        ranked.sort((a, b) => a.cost - b.cost);
        return [...new Set([ranked[0]?.windows, ranked[1]?.windows, usual.first_single ?? usual.joint?.windows])]
            .filter(checkpoint => checkpoint !== undefined);
    }
    const found = [...usual.checkpoints, ...(usual.joint === undefined ? [] : [usual.joint]),
        ...branch([...late.map(group => ({ ids: group.ids, cands: group.late_open_cands! })),
            ...groups.map(group => ({ ids: group.ids, cands: group.cands }))], false).checkpoints];
    const cheapest = new Map<string, (typeof found)[number]>();
    for (const checkpoint of found) {
        const key = JSON.stringify(checkpoint.windows);
        const known = cheapest.get(key);
        if (known === undefined || checkpoint.cost < known.cost) cheapest.set(key, checkpoint);
    }
    const ranked = [...cheapest.values()].sort((a, b) => a.cost - b.cost);
    return [...new Set([ranked[0]?.windows, ranked[1]?.windows, usual.first_single ?? usual.joint?.windows, ranked[2]?.windows])]
        .filter(checkpoint => checkpoint !== undefined).slice(0, MAX_TIGHTEN_CONFIRMS);
}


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
}


/**
 * The window deciders of a clock's planned inserters: inserters with the same windows share one (`deduplicateEntityTransfers`).
 * Inserters with a fuel clock have deciders of their own and are left out, as are inserters with no windows.
 */
export function deciderGroupsOf(windows: SerializableClockWindows, wired: readonly number[],
    unplanned?: Readonly<Record<string, unknown>>): string[][] {
    const groups = new Map<string, string[]>();
    for (const number of wired) {
        const id = `inserter:${number}`;
        const ranges = windows[id];
        if (ranges === undefined || unplanned?.[id] !== undefined) continue;
        const key = JSON.stringify([...ranges].sort((x, y) => x.start - y.start));
        groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    return [...groups.values()];
}


/** Inserters that shared a decider still share one, and there are no more deciders; inserters may join a decider */
export function keepsDeciderGroups(before: readonly (readonly string[])[], after: readonly (readonly string[])[]): boolean {
    const decider = new Map<string, number>();
    after.forEach((ids, index) => ids.forEach(id => decider.set(id, index)));
    return after.length <= before.length && before.every(ids => new Set(ids.map(id => decider.get(id) ?? -1)).size === 1);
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
    const baseline = toMap(windows);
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
export function tightenVerifiedClock({ config, selected, options, logger, recorded, original, legacy_export, accept, late_openings = true, onLateOpenings,
    onCapture }: TightenVerifiedClockInput): BlueprintGenerationResult | null {
    const { period, clock_windows } = selected;
    const proven = original ?? clock_windows;
    const screen_phases = screenPhasesOf(period);
    if (!Number.isInteger(period) || period <= 0 || selected.wake_ups <= 0 || !selected.as_built_holds || isFluidSetpoint(config)) return null;
    const swings = { fractional_swings: selected.fractional_swings, equal_output_shares: selected.equal_output_shares,
        exact_window_cycle: selected.exact_window_cycle };
    const planned: PlanningConfig = { ...config, overrides: { ...config.overrides, derive_clock_windows: false,
        terminal_swing_count: selected.used_terminal_swing_count, lcm: planningPeriodOf(config) ?? selected.used_lcm } };
    const wired = new Set(selected.wired_inserters.map(id => `inserter:${id}`));
    const build = withTrialWiring(planned, () => wired);
    const observed = selected.strategy.id === "moved_output_swing" || selected.strategy.id === "time_study_windows";
    const input = (windows: SerializableClockWindows, phases: number) =>
        [build, toMap(windows), period, logger, phases, undefined, FREE_RUNNING_CHECK_TICKS, undefined, observed, "wake-ups", swings] as const;
    const capture = recorded ?? verifiedCheck("capture", ...input(clock_windows, 1), "long-run");
    if (capture.stock === undefined || !capture.check.holds) return null;
    if (recorded === undefined) onCapture?.({ stock: capture.stock, check: capture.check });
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
    const checkpoints = screenTightening(clock_windows, groups, baseline_cost, (candidate, below) => {
        if (!keepsDeciderGroups(deciders, deciderGroupsOf(candidate, selected.wired_inserters, selected.unplanned_inserter_clocks))) return null;
        const run = verifiedCheck("screen", ...input(candidate, screen_phases), {
            screen: "tightening",
            discardAfterLongRun: wakeups => costKey({ wake_ups_per_minute: wakeups }) >= below,
        });
        if (!run?.check.holds || run.check.wake_ups === undefined) return null;
        const cost = costKey(run.check.wake_ups);
        if (cost >= below || !edgeIsSafe(candidate, run, cost === 0)) return null;
        if (cost === 0) {
            const margin = marginOf(proven, candidate, period);
            if (margin === null) return null;
            const proof = verifiedCheck("screen", ...input(margin, screen_phases));
            if (!proof.check.holds || proof.check.wake_ups?.wake_ups_per_minute !== 0 || !edgeIsSafe(margin, proof, false)) return null;
        }
        const by_ranges = new Map<string, string[]>();
        for (const { id } of changedWindows(proven, candidate, period)) {
            const key = JSON.stringify(candidate[id]);
            const ids = by_ranges.get(key) ?? [];
            ids.push(id);
            by_ranges.set(key, ids);
        }
        return editedGroupsHoldMargin(build, candidate, [...by_ranges.values()], period, logger, swings) ? cost : null;
    });
    if (checkpoints.length === 0) return null;

    let plan: ReturnType<typeof unclockedRun> | undefined;
    for (const windows of checkpoints) {
        const confirmation = verifiedCheck("confirm", ...input(windows, FULL_CHECK_START_PHASES));
        const { check } = confirmation;
        if (!check.holds || check.confirmation_cut !== undefined || check.wake_ups === undefined
            || (capture.check.long_run_proven === true && check.long_run_proven !== true)
            || costKey(check.wake_ups) >= baseline_cost || !edgeIsSafe(windows, confirmation, costKey(check.wake_ups) === 0)) continue;
        plan ??= unclockedRun(planned, { ...options, ...swings, logger });
        if (plan.run.duration.ticks !== period) return null;

        try {
            const clock = clockOfPlan(plan, { lane_hand_room: "never" });
            const verified = { ...plan, run: { ...plan.run, stability_check: {
                ...plan.run.stability_check, as_built: check, holds: check.holds,
            } } };
            const uses_slice_three = accept !== undefined
                && Object.values(windows).some(ranges => ranges.some(range => slice_three.has(range)));
            let countBaseline: (() => number) | undefined;
            const made = exportClock(verified, clock, toMap(windows), options, {
                histories: confirmation.result,
                left_open: new Map(Object.entries(selected.always_on_reasons ?? {})),
                fuel_hand_room_ticks: selected.fuel_hand_room_ticks,
                search: selected.search,
                derived_clock_windows: selected.derived_clock_windows,
                ...(uses_slice_three && legacy_export !== undefined && legacy_export.combinators === undefined && {
                    count_baseline: { windows: () => toMap(proven), receive: count => { countBaseline = count; } },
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
                // the decisions of the steps that made the windows: the tightened clock keeps their shape (see `repeatClassesOf`)
                ...(selected.metered_input_windows && { metered_input_windows: selected.metered_input_windows }),
                ...(selected.metered_output_windows && { metered_output_windows: selected.metered_output_windows }),
                ...(selected.staggered_input_windows && { staggered_input_windows: selected.staggered_input_windows }),
                ...(selected.region_copies && { region_copies: selected.region_copies }) };
            const confirmed = confirmation.stock === undefined ? undefined : { stock: confirmation.stock, check };
            if (legacy_export !== undefined && countBaseline !== undefined) legacy_export.combinators = countBaseline();
            if (accept?.(result, confirmed, capture.check.counters, uses_slice_three) !== false) return result;
        } catch (error) {
            if (!(error instanceof EntityRouteError)) throw error;
        }
    }
    return null;
}


type AcceptTightening<T> = (result: BlueprintGenerationResult, selected: TightenSelectedInput,
    counted_before: InserterCounters | undefined, uses_slice_three: boolean) => T | null;


/**
 * Tightens the selected clock, then once more from the clock the first pass accepted, reading the stock its confirmation
 * recorded. `acceptOf` takes or refuses each confirmed clock against the clock that pass started from; `nextOf` gives the
 * input of the next pass from an accepted clock (undefined: none). A pass that finds nothing keeps the clock before it.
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


/** The passes of `tightenInPasses` with these late-opening settings: the clock accepted last and its confirmed wake-ups */
function passesOf<T>(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    acceptOf: AcceptTightening<T>,
    nextOf: (accepted: T) => TightenSelectedInput | undefined,
    late: Pick<TightenVerifiedClockInput, "late_openings" | "onLateOpenings" | "onCapture">,
    first?: RecordedCapture): { value: T; wake_ups?: number } | null {
    const original = input.selected.clock_windows;
    let selected = input.selected;
    let recorded = first;
    let inherited_origin = false;
    let accepted: { value: T; wake_ups?: number } | null = null;
    for (let pass = 0; pass < MAX_TIGHTEN_PASSES; pass++) {
        let found: { value: T; confirmed?: RecordedCapture } | undefined;
        const from = selected;
        try {
            tightenVerifiedClock({ ...input, ...late, selected: from, recorded, original, accept: (result, confirmed, counted_before, uses_slice_three) => {
                const value = acceptOf(result, from, counted_before, inherited_origin || uses_slice_three);
                if (value === null) return false;
                inherited_origin ||= uses_slice_three;
                found = { value, confirmed };
                return true;
            } });
        } catch (error) {
            if (pass === 0 || !(error instanceof EntityRouteError)) throw error;
        }
        if (found === undefined) break;
        accepted = { value: found.value, wake_ups: found.confirmed?.check.wake_ups?.wake_ups_per_minute };
        if (pass + 1 >= MAX_TIGHTEN_PASSES || found.confirmed === undefined) break;
        const next = nextOf(found.value);
        if (next === undefined) break;
        selected = next;
        recorded = found.confirmed;
    }
    return accepted;
}
