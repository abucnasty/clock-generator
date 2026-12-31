import { FactorioBlueprint } from "../../blueprints/blueprint";
import { roundedDownWindowCycleTicks, subtickClockForWindowCycle, windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import { EntityId } from "../../entities";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import type { WindowRange } from "../run-log/timetable";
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
 *   fill a chest, a machine or a belt (`openingsPerMinute`).
 *
 * Null where the clock had no long run to count on. The selection compares it only between clocks equal on wake-ups
 * (`ClockRanking.signals_per_minute`); nothing judges a clock by it.
 */
export function signalsPerMinuteOf(
    counters: InserterCounters | undefined,
    blueprint: FactorioBlueprint,
    clock_window_cycle: WindowCycle,
    windows: DrillWindows,
): number | null {
    if (counters === undefined) {
        return null;
    }
    const switched_on = new Map(counters.inserters.map(it => [it.inserter_id, it.switch_ons_per_minute]));
    let signals = 0;
    for (const named of windowDecidersOf(blueprint)) {
        if (named.inserters !== undefined) {
            signals += Math.max(0, ...named.inserters.map(number => switched_on.get(EntityId.forInserter(number).id) ?? 0));
        } else if (named.drills !== undefined) {
            signals += Math.max(0, ...named.drills.map(number => drillOpeningsPerMinute(EntityId.forDrill(number).id, windows, clock_window_cycle)));
        }
    }
    return signals;
}

/** The windows of a clock's drills: those on its window cycle, and the user's on a counter of their own, which are not among them */
export type DrillWindows = Pick<BlueprintGenerationResult, "clock_windows" | "unplanned_inserter_clocks">;

export function drillOpeningsPerMinute(drill_id: string, { clock_windows, unplanned_inserter_clocks }: DrillWindows, clock_window_cycle: WindowCycle): number {
    const own = unplanned_inserter_clocks?.[drill_id];
    return own?.own_clock ? openingsPerMinute(own.windows ?? [own.window], own.modulus) : openingsPerMinute(clock_windows[drill_id] ?? [], clock_window_cycle);
}

/**
 * Times a minute that windows open, in the ticks the clock counts. A window that goes on over the end of the window cycle opens
 * once, and one of the whole cycle never does. In a window cycle of p/q ticks a tick moves the clock by q positions of 1/q tick,
 * so p ticks see each position once, and a window shorter than a tick opens in some of the cycles only.
 */
function openingsPerMinute(ranges: readonly WindowRange[], window_cycle: WindowCycle): number {
    const cycle_ticks = windowCycleTicks(window_cycle), exact = typeof window_cycle === "number" ? undefined : window_cycle;
    const { window_cycle_ticks: positions, scale } = subtickClockForWindowCycle(cycle_ticks, exact)
        ?? { window_cycle_ticks: roundedDownWindowCycleTicks(cycle_ticks, exact), scale: 1 };
    if (positions <= 0) return 0;
    const open = new Uint8Array(positions);
    for (const { start, end } of ranges) {
        open.fill(1, Math.ceil(start * scale - 1e-6), Math.floor(end * scale + 1e-6) + 1);
    }
    const openings = open.reduce((sum, is_open, at) => sum + (is_open === 1 && open[(at - scale + positions) % positions] === 0 ? 1 : 0), 0);
    return openings * 3600 / positions;
}
