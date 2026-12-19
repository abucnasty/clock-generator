import { verifiedCheck } from "./trial-as-built";
import type { Config } from "../config";
import { EnableControlMode } from "../config/schema";
import type { Logger } from "../common/logger";
import { OpenRange } from "../data-types";
import type { SerializableClockWindows } from "./clock";
import { withConfirmationCut } from "./confirmation-cut";
import { clockOnlyRunOf, fractionalSwingsOf, rebuildWindowBlueprints, type BlueprintGenerationResult } from "./plan/unclocked-run";
import { verificationPlanningConfigOf } from "./round-robin-polling-primitive-policy";
import { AS_BUILT_START_PHASES, FREE_RUNNING_CHECK_TICKS, FULL_CHECK_START_PHASES, LOOP_WINDOW_CHECK_TICKS, deciderBuildOrderOf, withExportedWiring } from "./trial";

type WindowRange = SerializableClockWindows[string][number];
const MAX_EDGE_GAP = 2;

function sameRanges(a: readonly WindowRange[], b: readonly WindowRange[]): boolean {
    return a.length === b.length && a.every(({ start, end }, i) => start === b[i].start && end === b[i].end);
}

/** Intersect corresponding ranges in counter order. Cycle-boundary splits must have the same range count, even if stored in a different order. */
function commonWindows(a: readonly WindowRange[], b: readonly WindowRange[]): WindowRange[] | null {
    if (a.length === 0 || a.length !== b.length) return null;
    const common = [];
    for (const [i, first] of a.entries()) {
        const second = b[i];
        const start = Math.max(first.start, second.start);
        const end = Math.min(first.end, second.end);
        if (start > end || Math.abs(first.start - second.start) > MAX_EDGE_GAP || Math.abs(first.end - second.end) > MAX_EDGE_GAP) return null;
        common.push({ start, end });
    }
    return sameRanges(a, b) ? null : common;
}

function groupsOf(config: Config, result: BlueprintGenerationResult) {
    const ids = result.schedule.inserter_combinators.flatMap(decider => decider.inserter_ids);
    // A control with two signals may be using a compound predicate, not one ordinary window decider.
    if (ids.length !== new Set(ids).size) return [];
    const fixed = new Set(config.inserters.flatMap((inserter, index) => {
        const mode = inserter.overrides?.enable_control?.mode;
        return mode === EnableControlMode.CLOCKED || mode === EnableControlMode.CONDITIONAL ? [inserter.id ?? index + 1] : [];
    }));
    return result.schedule.inserter_combinators.flatMap(({ inserter_ids }) => {
        if (inserter_ids.some(id => fixed.has(id))) return [];
        const ids = inserter_ids.map(id => `inserter:${id}`);
        const ranges = result.clock_windows[ids[0]];
        if (ranges === undefined || ids.some(id => result.unplanned_inserter_clocks?.[id] !== undefined
            || result.clock_windows[id] === undefined || !sameRanges(ranges, result.clock_windows[id]))) return [];
        return [{ ids, ranges: [...ranges].sort((a, b) => a.start - b.start || a.end - b.end) }];
    });
}

function wiringMatches(before: BlueprintGenerationResult, after: BlueprintGenerationResult, joined: readonly string[]): boolean {
    const groups = after.schedule.inserter_combinators.map(decider => decider.inserter_ids.map(id => `inserter:${id}`));
    const group_of = new Map(groups.flatMap(group => group.map(id => [id, group] as const)));
    const before_groups = before.schedule.inserter_combinators;
    return group_of.size === before_groups.reduce((sum, group) => sum + group.inserter_ids.length, 0)
        && before_groups.every(({ inserter_ids }) => {
            const group = group_of.get(`inserter:${inserter_ids[0]}`);
            return group !== undefined && inserter_ids.every(id => group_of.get(`inserter:${id}`) === group);
        })
        && joined.every(id => group_of.get(id) === group_of.get(joined[0]));
}

function checkedMerge(config: Config, result: BlueprintGenerationResult, clock_windows: SerializableClockWindows, joined: readonly string[],
    logger: Logger): BlueprintGenerationResult | null {
    const baseline = result.stability_check.as_built!;
    const before = baseline.wake_ups!.wake_ups_per_minute;
    const windows = new Map(Object.entries(clock_windows)
        .map(([id, ranges]) => [id, ranges.map(({ start, end }) => OpenRange.from(start, end))]));
    const rebuilt = rebuildWindowBlueprints(result, windows);
    if (rebuilt === undefined) return null;
    const candidate = { ...result, ...rebuilt, clock_windows };
    if (!wiringMatches(result, candidate, joined)) return null;
    const { ticks, exact_ticks } = result.simulation_duration;
    const planned = verificationPlanningConfigOf(config, result);
    const as_built = withExportedWiring({ ...planned, overrides: { ...planned.overrides, derive_clock_windows: false } }, candidate);
    // Unwired arms can have planning windows. Check that they do not change the relative order the model gives the wired arms.
    const order = deciderBuildOrderOf(as_built, windows, ticks);
    let previous = -1;
    for (const { inserter_ids } of candidate.schedule.inserter_combinators) {
        const place = order[`inserter:${inserter_ids[0]}`];
        if (place === undefined || place <= previous || inserter_ids.some(id => order[`inserter:${id}`] !== place)) return null;
        previous = place;
    }
    const starts = baseline.confirmation_cut === undefined
        ? Math.max(AS_BUILT_START_PHASES, baseline.start_phases_checked) : FULL_CHECK_START_PHASES;
    const long_run_ticks = result.loop_windows === undefined ? FREE_RUNNING_CHECK_TICKS : LOOP_WINDOW_CHECK_TICKS;
    const trial = withConfirmationCut(undefined, () => verifiedCheck("merge", as_built, windows, exact_ticks ?? ticks, logger, starts, undefined,
        long_run_ticks, undefined, false, "loop-windows", fractionalSwingsOf(result.output_cycle_plan, exact_ticks), wakes => wakes > before));
    const check = trial?.check;
    const after = check?.wake_ups?.wake_ups_per_minute;
    if (trial === null || !check?.holds || check.actual_output_items !== baseline.actual_output_items
        || (baseline.long_run_proven === true && check.long_run_proven !== true)
        || (check.pickup_phase_starts_checked ?? 0) < (baseline.pickup_phase_starts_checked ?? 0)
        || check.start_phases_checked < baseline.start_phases_checked
        || after === undefined || !Number.isFinite(after) || after > before) return null;
    return { ...candidate, stability_check: { ...result.stability_check, as_built: check }, clock_only_run: clockOnlyRunOf(trial.result) };
}

/** Try independent pairs in the original decider order, keeping each only after the normal listing checks accept it. */
export function mergeCloseWindows<T>(config: Config, result: BlueprintGenerationResult, logger: Logger,
    confirm: (candidate: BlueprintGenerationResult) => T | null): T | null {
    const baseline = result.stability_check.as_built;
    if (!baseline?.holds || !Number.isFinite(baseline.wake_ups?.wake_ups_per_minute)
        || result.subtick !== undefined || result.output_witness !== undefined || result.exhaust !== undefined
        || result.fuel_plan !== undefined || result.chest_drills !== undefined || result.random_margins !== undefined) return null;
    const groups = groupsOf(config, result);
    const used = new Set<number>();
    let accepted: T | null = null;
    let windows = result.clock_windows;
    for (const [i, first] of groups.entries()) {
        for (let j = i + 1; j < groups.length && !used.has(i); j++) {
            if (used.has(j)) continue;
            const second = groups[j];
            const common = commonWindows(first.ranges, second.ranges);
            if (common === null) continue;
            const ids = [...first.ids, ...second.ids];
            const edited = { ...windows, ...Object.fromEntries(ids.map(id => [id, common])) };
            try {
                const candidate = checkedMerge(config, result, edited, ids, logger);
                if (candidate === null) continue;
                const listed = confirm(candidate);
                if (listed === null) continue;
                accepted = listed;
                windows = edited;
                used.add(i);
                used.add(j);
            } catch (error) {
                logger.log(`Shared windows for ${ids.join(", ")} could not be checked: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }
    return accepted;
}
