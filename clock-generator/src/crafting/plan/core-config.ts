import type { Config } from "../../config";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { withBeltBuffers } from "../../config/modelled-chest";

type Lane = Config["belts"][number]["lanes"][number];
const needsEnd = (lane: Lane) => lane.lane_end === undefined &&
    !("consumption_per_second" in lane && lane.consumption_per_second !== undefined);

/**
 * The run consumes pickup geometry. The research profile describes how the build values were obtained. An infinity
 * chest that keeps the one item a belt pickup gives it reaches the core as a chest of that item (modelled-chest.ts).
 */
export function configForSimulator(config: Config): Config {
    if ("research" in config) {
        const { research: _research, ...build } = config;
        config = build;
    }
    config = withBeltBuffers(config);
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
