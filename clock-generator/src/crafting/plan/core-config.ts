import { sameItem } from "../../data/item-ref";
import type { Config } from "../../config";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { withByProductLanes, withoutDemandsMark } from "../../config/by-product-lanes";
import { withGameSpeeds } from "../../config/game-speeds";
import { withoutPastedBuild } from "../../config/pasted-build";
import { withBeltBuffers } from "../../config/modelled-chest";
import { filterRowsOf } from "../../config/belt-buffer";
import { modeledFluidProducts } from "../../config/setpoint-refusal";

type Lane = Config["belts"][number]["lanes"][number];
const needsEnd = (lane: Lane) => lane.lane_end === undefined &&
    !("consumption_per_second" in lane && lane.consumption_per_second !== undefined);

/**
 * The run consumes pickup geometry. The core knows no pasted blueprint. The research profile describes how the build values were obtained. An infinity
 * chest that keeps the one item a belt pickup gives it reaches the core as a chest of that item (modelled-chest.ts); any
 * other infinity chest of a config that was not parsed reaches it with its filter rows, none where the member is left out.
 * A rounded crafting speed reaches it as the game's (game-speeds.ts), and a by-product's lane without its rate (by-product-lanes.ts).
 */
export function configForSimulator(config: Config): Config {
    config = withoutPastedBuild(withoutDemandsMark(withByProductLanes(config)));
    if ("research" in config || "fluid_topology" in config) {
        const { research: _research, fluid_topology, ...build } = config;
        const modeled = config.setpoint.counts !== "destroyed" && modeledFluidProducts(fluid_topology).some(fluid => sameItem(fluid, config.setpoint.item));
        config = modeled ? { ...build, fluid_topology } : build;
    }
    config = withFilterRows(withBeltBuffers(withGameSpeeds(config)));
    if (!config.belts.some(belt => belt.lanes.some(needsEnd))) return config;
    const facts = laneFactsOfConfig(config);
    return {
        ...config,
        belts: config.belts.map(belt => {
            const ends = facts.lanesOf(belt.id);
            const lanes = belt.lanes.map((lane, index) => needsEnd(lane)
                ? { ...lane, lane_end: ends[index].lane_end } : lane) as typeof belt.lanes;
            return { ...belt, lanes };
        }),
    };
}

/** The config with every infinity chest holding its filter rows member, as the core requires it; the same object when none lacks it */
function withFilterRows(config: Config): Config {
    if (!config.chests?.some(chest => chest.type === "infinity-chest" && !Array.isArray(chest.item_filter))) return config;
    return { ...config, chests: config.chests.map(chest => chest.type === "infinity-chest" && !Array.isArray(chest.item_filter)
        ? { ...chest, item_filter: [...filterRowsOf(chest)] } : chest) };
}
