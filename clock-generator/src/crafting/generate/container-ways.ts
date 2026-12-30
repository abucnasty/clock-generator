import type { Logger } from "../../common/logger";
import type { Config } from "../../config";
import { canHoldSideBySide, sideBySidePaths, type ContainerWindows } from "../plan/container-windows";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { disturbanceTrialVerdictOf } from "../trial/trial";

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
