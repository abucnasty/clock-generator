import type { Logger } from "../../common/logger";
import type { Config } from "../../config";
import { canHoldSideBySide, sideBySidePaths, type ContainerWindows } from "../plan/container-windows";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { fraction } from "../../data-types/fraction";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { outputPartsOf, type OutputPath } from "../sequence/cycle/swing-counts";
import { disturbanceTrialVerdictOf } from "../trial/trial";

/**
 * The better of the clocks `make` gives for each way the inserters into containers side by side can open: one that holds as
 * built, then one that gets back from every loss, then the one with fewer wake-ups. The one clock on every other build.
 */
export function bestOfContainerWindows(config: Config, logger: Logger, make: (way?: ContainerWindows) => BlueprintGenerationResult): BlueprintGenerationResult {
    const holds = (clock: BlueprintGenerationResult) => clock.stability_check.as_built?.holds ?? false;
    let together: BlueprintGenerationResult;
    try {
        together = make();
    } catch (error) {
        const turns = hasTwoWays(config) ? turnsClock(make, logger) : null;
        if (turns !== null && holds(turns)) return turns;
        throw error;
    }
    if (together.stability_check.as_built === undefined || !hasTwoWays(config)) return together;
    const turns = turnsClock(make, logger);
    if (turns === null || !holds(turns)) return together;
    if (!holds(together)) return turns;
    const survives = (clock: BlueprintGenerationResult) => disturbanceTrialVerdictOf(config, clock, logger).disturbance_trial?.survives === true;
    const [turns_survive, together_survives] = [survives(turns), survives(together)];
    if (turns_survive !== together_survives) return turns_survive ? turns : together;
    const wakeUps = (clock: BlueprintGenerationResult) => clock.stability_check.as_built?.wake_ups?.wake_ups_per_minute ?? Infinity;
    return wakeUps(turns) < wakeUps(together) ? turns : together;
}

/** The output paths where the build has containers side by side to fill, else none; none too for a build that cannot be read, whose own refusal is the one to show */
function readableSideBySidePaths(config: Config): OutputPath[] {
    if (!canHoldSideBySide(config)) return [];
    try {
        return sideBySidePaths(config, createEntityRegistryFromConfig(config));
    } catch {
        return [];
    }
}

const hasTwoWays = (config: Config) => readableSideBySidePaths(config).length > 0;

function turnsClock(make: (way: ContainerWindows) => BlueprintGenerationResult, logger: Logger): BlueprintGenerationResult | null {
    try {
        return make("turns");
    } catch (error) {
        logger.log(`Turns at the output containers: none (${error instanceof Error ? error.message : error})`);
        return null;
    }
}

/** Output swings a cycle of any one taker, at most, in the counts the generator tries where containers stand side by side */
const MAX_TAKER_SWINGS = 12;

/**
 * The highest output swing count the generator tries by itself on a build whose machines put the product into containers side
 * by side; Infinity on every other build. A count far above it empties the containers in bursts longer than the stock they
 * reach in the check's warm-up, so it falls a hand short, and its window cycle is too long for a long run.
 */
export function highestContainerSwingCount(config: Config): number {
    const side_by_side = readableSideBySidePaths(config).filter(it => it.containers.length > 1);
    // the taker with the largest part of its machine's swings is the first to reach the limit
    return Math.min(...side_by_side.flatMap(outputPartsOf).map(({ part }) => fraction(MAX_TAKER_SWINGS).divide(part).floor()));
}
