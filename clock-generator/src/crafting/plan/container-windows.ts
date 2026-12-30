import type { Config } from "../../config";
import { OpenRange } from "../../data-types";
import { gcdNumberSigned } from "../../data-types/fraction";
import type { Inserter, ReadableEntityRegistry } from "../../entities";
import { MARGIN_SHIFT_TICKS } from "../candidates/margin-shift";
import { outputPathOf, type OutputPath } from "../sequence/cycle/swing-counts";
import { targetItemOf, targetMachinesOf } from "../sequence/cycle/target-ends";
import type { BuildRun } from "./unclocked-run-types";

/**
 * How the inserters open that put a machine's product into containers side by side. The takers of each container carry its even
 * part and no more, so a container that gets less than its part leaves them without a hand:
 * - `together`: at the same ticks, whenever the plan opens one of them, so that none has the machine to itself for longer;
 * - `turns`: one at a time, each for an equal part of the window cycle a hand. This wakes them less where the machine has to
 *   craft almost all the time, and leaves some of them short where it makes its product in bursts.
 */
export type ContainerWindows = "together" | "turns";

/** Whether the build has the containers for it at all, read off the config alone */
export function canHoldSideBySide({ chests, inserters }: Config): boolean {
    return (chests?.length ?? 0) > 1 && new Set(inserters.flatMap(({ source }) => source.type === "chest" ? [source.id] : [])).size > 1;
}

/** The output paths of the machines that make the target, where one of them puts it into containers side by side; else none */
export function sideBySidePaths(config: Config, registry: ReadableEntityRegistry): OutputPath[] {
    const target = targetItemOf(config.setpoint);
    if (target.counts !== "made") return [];
    const paths = targetMachinesOf(target, registry).map(machine => outputPathOf(machine, registry));
    return paths.some(it => it.containers.length > 1) ? paths : [];
}

/** The windows of the plan with those of such inserters opened as `way` says; the plan's own on every other build */
export function withContainerWindows(windows: Map<string, OpenRange[]>, config: Config, run: BuildRun, way: ContainerWindows): Map<string, OpenRange[]> {
    const paths = canHoldSideBySide(config) ? sideBySidePaths(config, run.entity_registry) : [];
    if (paths.length === 0) return windows;
    const result = new Map(windows);
    const handsOf = turnsOfPlan(paths, run);
    for (const { feeders, containers } of paths) {
        const own = feeders.map(it => windows.get(it.entity_id.id) ?? []);
        if (containers.length < 2 || own.some(it => it.length === 0)) continue;
        const opened = way === "together" ? feeders.map(() => OpenRange.reduceRanges(own.flat())) : handsOf(feeders);
        opened?.forEach((ranges, index) => result.set(feeders[index].entity_id.id, ranges));
    }
    return result;
}

/** The turns of each of some feeders over the window cycle, one for every whole hand it moves; null where its hands are not whole */
function turnsOfPlan(paths: OutputPath[], run: BuildRun): (feeders: Inserter[]) => OpenRange[][] | null {
    const itemsOf = ({ entity_id }: Inserter) => {
        const planned = run.swing_counts.get(entity_id);
        return planned === undefined ? 0 : planned.total_transfer_count.toDecimal() * planned.items_per_count;
    };
    const taken_out = paths.flatMap(it => it.containers.length === 0 ? it.feeders : it.takers).reduce((sum, it) => sum + itemsOf(it), 0);
    const plan_cycles = run.total_expected_output / taken_out;
    const window_cycle = Number(run.duration.exact_ticks ?? run.duration.ticks);
    return feeders => {
        const items_per_turn = feeders.map(it => run.swing_counts.get(it.entity_id)?.items_per_count ?? 1).reduce((a, b) => a * b / gcdNumberSigned(a, b));
        const rounds = Math.round(itemsOf(feeders[0]) * plan_cycles / items_per_turn * 1e6) / 1e6;
        const turn_ticks = window_cycle / (rounds * feeders.length);
        if (!Number.isInteger(rounds) || rounds < 1 || turn_ticks < 2 + MARGIN_SHIFT_TICKS) return null;
        return feeders.map((_, index) => Array.from({ length: rounds }, (_, round) => {
            const turn = round * feeders.length + index;
            return OpenRange.from(Math.round(turn * turn_ticks), Math.round((turn + 1) * turn_ticks) - 1 - MARGIN_SHIFT_TICKS);
        }));
    };
}
