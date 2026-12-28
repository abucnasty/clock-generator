import { FactorioBlueprint } from "../../blueprints/blueprint";
import { EntityId } from "../../entities";
import type { ChestDrillClock } from "../generate/chest-drill-windows";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { clockWindowsOf } from "../run-log/timetable";
import type { InserterCounters } from "../wake-ups/inserter-counters";
import { windowDecidersOf } from "../installation";

/**
 * The signals a clock sends in a minute, beside its wake-ups (GOALS.md, goal 2): the activation signals of its window deciders.
 *
 * A window decider sends one signal each time one of its enable windows opens, and that switches on every inserter or drill
 * wired to it. Each signal costs the game time on its own, for every inserter on the decider's network, so the count is of
 * signals sent, not of inserters switched on: inserters that share a decider share its signals. A window's closing edge is a
 * second change of the output; it is not counted, since there is one for each opening edge.
 *
 * It is read from the clock-only run the wake-ups are counted on (`as_built.counters`, same ticks):
 * - a decider that switches inserters sends as many signals as the most of its inserters were switched on, which is the same
 *   for all of them but a window that finds one still enabled;
 * - a decider that switches drills sends one signal for each time a window of the drills opens in a window cycle, whether they
 *   fill a chest, a machine or a belt (`drillOpenings`).
 *
 * Null where the clock had no long run to count on. The selection compares it only between clocks equal on wake-ups
 * (`ClockRanking.signals_per_minute`); nothing judges a clock by it.
 */
export function signalsPerMinuteOf(
    counters: InserterCounters | undefined,
    blueprint: FactorioBlueprint,
    chest_drills: readonly ChestDrillClock[] | undefined,
    clock_window_cycle_ticks: number,
    windows: DrillWindows,
): number | null {
    if (counters === undefined) {
        return null;
    }
    const switched_on = new Map(counters.inserters.map(it => [it.inserter_id, it.switch_ons_per_minute]));
    const drills = new Map((chest_drills ?? []).map(it => [it.drill_id, it.window_count]));
    let signals = 0;
    for (const named of windowDecidersOf(blueprint)) {
        if (named.inserters !== undefined) {
            signals += Math.max(0, ...named.inserters.map(number => switched_on.get(EntityId.forInserter(number).id) ?? 0));
        } else if (named.drills !== undefined) {
            signals += Math.max(0, ...named.drills.map(number => drills.get(number) || drillOpenings(EntityId.forDrill(number).id, windows, clock_window_cycle_ticks))) * 3600 / clock_window_cycle_ticks;
        }
    }
    return signals;
}

/** The windows of a clock's drills: those on its window cycle, and the user's on a counter of their own, which are not among them */
type DrillWindows = Pick<BlueprintGenerationResult, "clock_windows" | "unplanned_inserter_clocks">;

/**
 * Times a drill's windows open in a window cycle, on average where they are on a counter of their own. A window that goes on over
 * the end of the cycle opens once, and a drill enabled for the whole cycle never does.
 */
function drillOpenings(drill_id: string, { clock_windows, unplanned_inserter_clocks }: DrillWindows, clock_window_cycle_ticks: number): number {
    const own = unplanned_inserter_clocks?.[drill_id];
    const [ranges, repeat_ticks] = own?.own_clock ? [own.windows ?? [own.window], own.modulus] : [clock_windows[drill_id] ?? [], clock_window_cycle_ticks];
    return clockWindowsOf(ranges, repeat_ticks).filter(window => window.ticks < repeat_ticks).length * clock_window_cycle_ticks / repeat_ticks;
}
