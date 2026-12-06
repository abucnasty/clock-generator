import type { Config } from "../../config";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";

type Lane = Config["belts"][number]["lanes"][number];
const needsEnd = (lane: Lane) => lane.lane_end === undefined &&
    !("consumption_per_second" in lane && lane.consumption_per_second !== undefined);

/** Materialize the generator's inferred lane ends for the simulator, which consumes explicit pickup geometry. */
export function configForSimulator(config: Config): Config {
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
