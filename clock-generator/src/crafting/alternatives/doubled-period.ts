import type { Config } from "../../config";
import { withPlanningPeriod } from "../../config/planning-period";
import { itemLabel } from "../../data/item-ref";
import { Entity, EntityId, type ReadableEntityRegistry } from "../../entities";
import { swingCountOf } from "../candidates/backward-scheduling";
import { userForcedTerminalSwingCount, withInternalTerminalSwingCount } from "../generate/output-swing-pass";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { observedWindowCycleExceedsLimit } from "./alternatives-types";

/** The build as it is planned on the doubled window cycle, with the output cycles and the output swings in it */
export interface DoubledPeriod {
    config: Config;
    cycles: number;
    swings: number;
}

/**
 * The build planned with one output swing, or the count the user asks for, on twice the window cycle that its whole hands need. Only
 * where inserters bring different items into a container that an inserter takes from: each fills it at its own pace, and with more
 * swings in a window cycle they can meet without waiting. Undefined on any other build, and where the cycle gets too long.
 */
export function doubledPeriodOf(config: Config): DoubledPeriod | undefined {
    if (config.setpoint.counts === "destroyed" || !hasContainerOfSeveralBringers(createEntityRegistryFromConfig(config))) return undefined;
    const swings = userForcedTerminalSwingCount(config) ? config.overrides!.terminal_swing_count! : 1;
    const count = swingCountOf(config, swings);
    if (count === undefined) return undefined;
    const cycles = 2 * count.whole_hand_cycles;
    if (observedWindowCycleExceedsLimit(cycles * count.cycle_ticks.numerator / count.cycle_ticks.denominator)) return undefined;
    return { config: withInternalTerminalSwingCount(withPlanningPeriod(config, cycles), swings), cycles, swings };
}

/** Whether an inserter takes from a container into which two inserters bring different items; one that moves no item counts as none */
function hasContainerOfSeveralBringers(registry: ReadableEntityRegistry): boolean {
    const inserters = registry.getAll().filter(Entity.isInserter).filter(({ filtered_items }) => [...filtered_items].length > 0);
    const taken_from = new Set(inserters.map(({ source }) => source.entity_id.id));
    const brought = new Map<string, string>();
    return inserters.some(({ sink, filtered_items }) => {
        const { entity_id } = sink;
        if (!EntityId.isChest(entity_id) || !taken_from.has(entity_id.id)) return false;
        const items = [...filtered_items].map(item => itemLabel(item)).sort().join();
        const others = brought.get(entity_id.id);
        brought.set(entity_id.id, items);
        return others !== undefined && others !== items;
    });
}
