import { pushTo } from '../../common/group-by';
import type { OpenRange } from '../../data-types';
import { checkedClock, clockBeltOf, clockOfPlan } from '../plan/unclocked-run';
import { fractionalSwingsOf, type BlueprintGenerationResult, type GenerateClockOptions } from '../plan/unclocked-run-types';
import type { UnclockedRun } from '../plan/unclocked-run-build';
import { checkedTaktClock } from '../plan/takt-output-hands';
import { runClockOnBuild } from '../trial/trial-core';
import type { TurnGroup } from '../installation';
import type { AlwaysOnReason } from '../clock/enable-control-router';
import { reasonOf, type MakerReason } from '../run-log/maker-log';
import { withTickPurpose } from '../run-log/tick-ledger';
import { MARGIN_SHIFT_TICKS, shiftedWindows } from './margin-shift';


/**
 * Whether the clock holds, and still holds when every group of windows (the inserters and drills that have the same
 * windows) is moved a tick either way with the others where they are: one run of the build on each, from the cold start.
 * A clock that holds at one placement and not next to it is not offered (working rule 3). The reason it is not, or null.
 */
export function holdsWithMargin(plan: UnclockedRun, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): string | null {
    const failure = marginFailureOf(plan, windows, window_cycle_ticks);
    return failure === null ? null : marginText(failure);
}


/** Where a clock does not hold with its margin: as it stands, or with a group of windows moved a tick (the group's windows and the inserters that have them) */
export type MarginFailure = { check: "as_placed" } | { check: "shifted"; shift_ticks: number; windows: string; inserters: string[] };


/** The reason of a margin failure, as a code of the maker log */
export function marginReasonOf(failure: MarginFailure): MakerReason {
    return reasonOf("margin_check", { check: failure.check, shift_ticks: failure.check === "shifted" ? failure.shift_ticks : null,
        group_size: failure.check === "shifted" ? failure.inserters.length : null });
}


/** The sentence a margin failure has in a result */
export function marginText(failure: MarginFailure): string {
    return failure.check === "as_placed" ? "the enable windows do not hold"
        : `the enable windows ${failure.windows} (${failure.inserters.join(", ")}) do not hold ${failure.shift_ticks > 0 ? "+" : ""}${failure.shift_ticks} tick`;
}


/** `holdsWithMargin` with the failure as data: the first group moved a tick that does not hold, or the clock as it stands */
export function marginFailureOf(plan: UnclockedRun, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): MarginFailure | null {
    const swings = fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks);
    const holdsOn = (on: Map<string, OpenRange[]>) =>
        withTickPurpose("margin_check", () => runClockOnBuild(plan.config, on, window_cycle_ticks, plan.logger, swings).stability_check.holds, { claim: true });
    if (!holdsOn(windows)) return { check: "as_placed" };
    const groups = new Map<string, string[]>();
    for (const [id, ranges] of windows) {
        const key = ranges.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(",");
        pushTo(groups, key, id);
    }
    for (const [key, ids] of groups) {
        for (const ticks of [-MARGIN_SHIFT_TICKS, MARGIN_SHIFT_TICKS]) {
            const moved = new Map(windows);
            for (const id of ids) moved.set(id, shiftedWindows(windows.get(id)!, ticks, window_cycle_ticks));
            if (!holdsOn(moved)) {
                return { check: "shifted", shift_ticks: ticks, windows: key, inserters: ids };
            }
        }
    }
    return null;
}


/**
 * The clock of the windows as the generator exports it, checked as a clock with windows of its own is (the clock-only runs
 * from the start phases and the long run): it holds when that check does
 */
export function finishedClock(
    made: UnclockedRun,
    windows: Map<string, OpenRange[]>,
    turns: TurnGroup[],
    options: GenerateClockOptions,
    /** The takers busy the whole window cycle, which the windows leave out */
    left_open: ReadonlyMap<string, AlwaysOnReason>,
    /** A constructed schedule's margins belong to its windows, never to the planning history's windows. */
    constructed?: Pick<BlueprintGenerationResult, "random_margins">,
    /** How far the clock-only check goes, and who is given it (see checkedClock); the whole check by default */
    check: Pick<NonNullable<Parameters<typeof checkedClock>[4]>, "through" | "onAsBuilt" | "verified"> & { takt_hands?: boolean } = {},
): BlueprintGenerationResult {
    // the windows carry the room for one hand themselves (see roundRobinPollingWindows); the clock names the belt they are made for
    const exported = clockOfPlan(made, { ...options, lane_hand_room: "always" });
    const belt = clockBeltOf(made.config, made.run.entity_registry, windows);
    const named = { ...exported, ...(constructed === undefined ? {} : { random_margins: constructed.random_margins }), belt, turns };
    const { takt_hands, ...extras } = check;
    const finish = takt_hands === true ? checkedTaktClock : checkedClock;
    const result = finish(made, named, windows, { ...options, verify_as_built: true }, { left_open, ...extras });
    // the check of the plan's run is the same object for every clock made from the plan, and the next clock's check
    // overwrites it: this clock keeps a copy of its own
    return { ...result, stability_check: { ...result.stability_check, holds: result.stability_check.as_built?.holds ?? false } };
}
