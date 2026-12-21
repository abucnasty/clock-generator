import assert from "../../common/assert";
import { OpenRange } from "../../data-types";
import { Entity } from "../../entities";
import { checkedClock, clockOfPlan, withRoomForRandomAmounts } from "../plan/unclocked-run";
import { BlueprintGenerationResult, GenerateClockOptions } from "../plan/unclocked-run-types";
import { UnclockedRun } from "../plan/unclocked-run-build";
import { exhaustWindowRanges, takesResultOf } from "../exhaust";
import { evenWindows } from "./time-division-windows";

/**
 * The clock of a plan whose results come too rarely for whole hands in a window cycle (exhaust.ts): the inserters that
 * bring the item destroyed get one window for each hand, spread evenly over the window cycle, as even hands gives them; the
 * inserters that take each result out of the container get the result's one window a window cycle, opened in turn
 * ("staggered"). Nothing is read off the planning run: the windows are the arithmetic's, the simulator runs them for
 * several window cycles (checkedClock), and the clock holds where both hold.
 */
export function exhaustClockOfPlan(plan: UnclockedRun, options: GenerateClockOptions = {}): BlueprintGenerationResult {
    const { entity_registry, swing_counts, output_cycle_plan, duration } = plan.run;
    assert(output_cycle_plan.exhaust !== undefined, "the plan has no enable windows of results");
    const plans = [...output_cycle_plan.exhaust];
    const registry = entity_registry;
    const window_cycle_ticks = duration.ticks;
    const windows = new Map<string, OpenRange[]>();
    for (const inserter of registry.getAll().filter(Entity.isInserter)) {
        if (takesResultOf(plans, inserter.entity_id)) {
            continue;
        }
        const transfer = swing_counts.get(inserter.entity_id);
        assert(transfer !== undefined, `${inserter.entity_id.id} is not in the plan's hand counts`);
        const hands = transfer.total_transfer_count.toDecimal();
        assert(Number.isInteger(hands) && hands > 0, `${inserter.entity_id.id} moves ${hands} hands each window cycle, not a whole number`);
        windows.set(inserter.entity_id.id, evenWindows(hands, inserter.animation.total.ticks, window_cycle_ticks));
    }
    for (const result_plan of plans) {
        for (const [inserter_id, ranges] of exhaustWindowRanges(result_plan)) {
            windows.set(inserter_id, ranges);
        }
    }
    // the windows' room for the spread of each result, as every destroyed target's clock reports it (it adds none here:
    // each window is made for the result's count at that share)
    const room = withRoomForRandomAmounts(plan, windows);
    const clock = { ...clockOfPlan(plan, { ...options, lane_hand_room: "never" }), random_margins: room.random_margins };
    const result = checkedClock(plan, clock, room.windows, { ...options, verify_as_built: true });
    const holds = plans.every(it => it.container.headroom !== null && it.container.headroom >= 0);
    // the planning run's windows are not this clock's: it holds where its own windows hold in the simulator and the arithmetic holds
    result.stability_check.holds = (result.stability_check.as_built?.holds ?? false) && holds;
    return { ...result, exhaust: { plans, holds } };
}
