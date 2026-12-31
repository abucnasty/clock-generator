import type { Config } from "../../config";
import { pushTo } from "../../common/group-by";
import { EnableControlMode } from "../../common/enable-control-types";
import type { Logger } from "../../common/logger";
import type { OpenRange } from "../../data-types";
import type { SerializableClockWindows } from "../clock/clock";
import type { BlueprintGenerationResult, ClockOnlyRun } from "../plan/unclocked-run-types";
import type { AsBuiltRun } from "../trial/trial-as-built";
import { windowMap } from "./windows";

type WindowRange = SerializableClockWindows[string][number];
const MAX_EDGE_GAP = 2;
type MergeVerify = (clock_windows: SerializableClockWindows, windows: Map<string, OpenRange[]>,
    canUseBlueprint: (candidate: BlueprintGenerationResult) => boolean, before_wakes: number) =>
    { candidate: BlueprintGenerationResult; check: AsBuiltRun["check"] | undefined; clock_only_run: ClockOnlyRun | undefined } | null;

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
        pushTo(groups, key, id);
    }
    return [...groups.values()];
}

/** Inserters that shared a decider still share one, and there are no more deciders; inserters may join a decider */
export function keepsDeciderGroups(before: readonly (readonly string[])[], after: readonly (readonly string[])[]): boolean {
    const decider = new Map<string, number>();
    after.forEach((ids, index) => ids.forEach(id => decider.set(id, index)));
    return after.length <= before.length && before.every(ids => new Set(ids.map(id => decider.get(id) ?? -1)).size === 1);
}

/** Unwired arms can have planning windows. Check that they do not change the relative order the model gives the wired arms. */
export function deciderOrderMatches(candidate: BlueprintGenerationResult, order: Readonly<Record<string, number>>): boolean {
    let previous = -1;
    for (const id of candidate.schedule.inserter_combinators.flatMap(decider => decider.inserter_ids)) {
        const place = order[`inserter:${id}`];
        if (place === undefined || place <= previous) return false;
        previous = place;
    }
    return true;
}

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
    const groupIds = (result: BlueprintGenerationResult) =>
        result.schedule.inserter_combinators.map(decider => decider.inserter_ids.map(id => `inserter:${id}`));
    const before_groups = groupIds(before);
    const after_groups = groupIds(after);
    const group_of = new Map(after_groups.flatMap((group, index) => group.map(id => [id, index] as const)));
    return group_of.size === before_groups.reduce((sum, group) => sum + group.length, 0)
        && keepsDeciderGroups(before_groups, after_groups)
        && joined.every(id => group_of.get(id) === group_of.get(joined[0]));
}

function checkedMerge(result: BlueprintGenerationResult, clock_windows: SerializableClockWindows, joined: readonly string[],
    verify: MergeVerify): BlueprintGenerationResult | null {
    const baseline = result.stability_check.as_built!;
    const before = baseline.wake_ups!.wake_ups_per_minute;
    const attempt = verify(clock_windows, windowMap(clock_windows), candidate => wiringMatches(result, candidate, joined), before);
    const check = attempt?.check;
    const after = check?.wake_ups?.wake_ups_per_minute;
    if (attempt === null || !check?.holds || check.actual_output_items !== baseline.actual_output_items
        || (baseline.long_run_proven === true && check.long_run_proven !== true)
        || (check.pickup_phase_starts_checked ?? 0) < (baseline.pickup_phase_starts_checked ?? 0)
        || check.start_phases_checked < baseline.start_phases_checked
        || after === undefined || !Number.isFinite(after) || after > before) return null;
    return { ...attempt.candidate, stability_check: { ...result.stability_check, as_built: check }, clock_only_run: attempt.clock_only_run };
}

/**
 * Candidate clocks formed by intersecting one pair of close window deciders (within `MAX_EDGE_GAP` ticks on every edge).
 * Empty where `mergeCloseWindows` cannot merge any pair. Used to check whether a close-window merge can still lower wake-ups.
 */
export function closeWindowMerges(clock_windows: SerializableClockWindows, wired: readonly number[]): SerializableClockWindows[] {
    const deciders = deciderGroupsOf(clock_windows, wired).map(ids => ({
        ids, ranges: [...clock_windows[ids[0]]].sort((a, b) => a.start - b.start || a.end - b.end),
    }));
    const merges: SerializableClockWindows[] = [];
    for (const [i, first] of deciders.entries()) {
        for (let j = i + 1; j < deciders.length; j++) {
            const second = deciders[j];
            const common = commonWindows(first.ranges, second.ranges);
            if (common === null) continue;
            merges.push({ ...clock_windows, ...Object.fromEntries([...first.ids, ...second.ids].map(id => [id, common])) });
        }
    }
    return merges;
}

/** Try independent pairs in the original decider order, keeping each only after the normal listing checks accept it. */
export function mergeCloseWindows<T>(config: Config, result: BlueprintGenerationResult, logger: Logger, verify: MergeVerify,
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
                const candidate = checkedMerge(result, edited, ids, verify);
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
