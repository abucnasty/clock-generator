import type { Logger } from "../../common/logger";
import type { Config } from "../../config";
import { OpenRange } from "../../data-types";
import { gcdNumberSigned } from "../../data-types/fraction";
import type { Inserter, ReadableEntityRegistry } from "../../entities";
import { MARGIN_SHIFT_TICKS } from "../candidates/margin-shift";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { outputPathOf, type OutputPath } from "../sequence/cycle/swing-counts";
import { targetItemOf, targetMachinesOf } from "../sequence/cycle/target-ends";
import { disturbanceTrialVerdictOf } from "../trial/trial";
import type { BlueprintGenerationResult, BuildRun } from "./unclocked-run-types";

/**
 * How the inserters open that put a machine's product into containers side by side. The takers of each container carry its even
 * part and no more, so a container that gets less than its part leaves them without a hand:
 * - `together`: at the same ticks, whenever the plan opens one of them, so that none has the machine to itself for longer;
 * - `turns`: one at a time, each for an equal part of the window cycle a hand. This wakes them less where the machine has to
 *   craft almost all the time, and leaves some of them short where it makes its product in bursts.
 */
export type ContainerWindows = "together" | "turns";

/** Whether the build has the containers for it at all, read off the config alone */
function canHoldSideBySide({ chests, inserters }: Config): boolean {
    return (chests?.length ?? 0) > 1 && new Set(inserters.flatMap(({ source }) => source.type === "chest" ? [source.id] : [])).size > 1;
}

/** The output paths of the machines that make the target, where one of them puts it into containers side by side; else none */
function sideBySidePaths(config: Config, registry: ReadableEntityRegistry): OutputPath[] {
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
        return planned === undefined ? 0 : planned.total_transfer_count.toDecimal() * planned.stack_size;
    };
    const taken_out = paths.flatMap(it => it.containers.length === 0 ? it.feeders : it.takers).reduce((sum, it) => sum + itemsOf(it), 0);
    const plan_cycles = run.total_expected_output / taken_out;
    const window_cycle = Number(run.duration.exact_ticks ?? run.duration.ticks);
    return feeders => {
        const items_per_turn = feeders.map(it => run.swing_counts.get(it.entity_id)?.stack_size ?? 1).reduce((a, b) => a * b / gcdNumberSigned(a, b));
        const rounds = Math.round(itemsOf(feeders[0]) * plan_cycles / items_per_turn * 1e6) / 1e6;
        const turn_ticks = window_cycle / (rounds * feeders.length);
        if (!Number.isInteger(rounds) || rounds < 1 || turn_ticks < 2 + MARGIN_SHIFT_TICKS) return null;
        return feeders.map((_, index) => Array.from({ length: rounds }, (_, round) => {
            const turn = round * feeders.length + index;
            return OpenRange.from(Math.round(turn * turn_ticks), Math.round((turn + 1) * turn_ticks) - 1 - MARGIN_SHIFT_TICKS);
        }));
    };
}

/**
 * The better of the clocks `make` gives for each way the inserters into containers side by side can open: one that holds as
 * built, then one that gets back from every loss, then the one with fewer wake-ups. The one clock on every other build.
 */
export function bestOfContainerWindows(config: Config, logger: Logger, make: (way?: ContainerWindows) => BlueprintGenerationResult): BlueprintGenerationResult {
    const together = make();
    if (together.stability_check.as_built === undefined || !canHoldSideBySide(config)
        || sideBySidePaths(config, createEntityRegistryFromConfig(config)).length === 0) return together;
    const turns = turnsClock(make, logger);
    const holds = (clock: BlueprintGenerationResult) => clock.stability_check.as_built?.holds ?? false;
    if (turns === null || !holds(turns)) return together;
    if (!holds(together)) return turns;
    const survives = (clock: BlueprintGenerationResult) => disturbanceTrialVerdictOf(config, clock, logger).disturbance_trial?.survives === true;
    const [turns_survive, together_survives] = [survives(turns), survives(together)];
    if (turns_survive !== together_survives) return turns_survive ? turns : together;
    const wakeUps = (clock: BlueprintGenerationResult) => clock.stability_check.as_built?.wake_ups?.wake_ups_per_minute ?? Infinity;
    return wakeUps(turns) < wakeUps(together) ? turns : together;
}

function turnsClock(make: (way: ContainerWindows) => BlueprintGenerationResult, logger: Logger): BlueprintGenerationResult | null {
    try {
        return make("turns");
    } catch (error) {
        logger.log(`Turns at the output containers: none (${error instanceof Error ? error.message : error})`);
        return null;
    }
}

/** Output swings a cycle of each taker, at most, in the counts the generator tries where containers stand side by side */
const MAX_TAKER_SWINGS = 12;

/**
 * The highest output swing count the generator tries by itself on a build whose machines put the product into containers side
 * by side; Infinity on every other build. A count far above it empties the containers in bursts longer than the stock they
 * reach in the check's warm-up, so it falls a hand short, and its window cycle is too long for a long run.
 */
export function highestContainerSwingCount(config: Config): number {
    if (!canHoldSideBySide(config)) return Infinity;
    const side_by_side = sideBySidePaths(config, createEntityRegistryFromConfig(config)).filter(it => it.containers.length > 1);
    return side_by_side.length === 0 ? Infinity : MAX_TAKER_SWINGS * Math.max(...side_by_side.map(it => it.takers.length));
}
