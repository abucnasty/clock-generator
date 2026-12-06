import type { Config } from "../../config";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";

type Lane = Config["belts"][number]["lanes"][number];
const needsEnd = (lane: Lane) => lane.lane_end === undefined &&
    !("consumption_per_second" in lane && lane.consumption_per_second !== undefined);

/** The run consumes pickup geometry. The research profile describes how the build values were obtained. */
export function configForSimulator(config: Config): Config {
    if ("research" in config) {
        const { research: _research, ...build } = config;
        config = build;
    }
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
