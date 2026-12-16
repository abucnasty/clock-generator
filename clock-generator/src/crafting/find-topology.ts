import type { Config } from "../config";
import { sharedLanesOf } from "./checked-lanes";
import type { FindLaneCoverageWarning, FindTopology } from "./rank";
import { modelLanesOf, takerSpacingUnknown } from "./shared-lane-lanes";
import { droppedOntoSharedLanes } from "./shared-lane-verdict";

export function findTopologyOf(config: Config): FindTopology {
    try {
        // The copies trial reads these same modelled lanes before it lays them out with the judging feeders.
        const shared = sharedLanesOf(config);
        const unchecked_build_facts: FindLaneCoverageWarning[] = shared
            .filter(({ belt_id, lane, role }) => role !== "output" && takerSpacingUnknown(config, belt_id, lane))
            .map(({ belt_id, lane }) => ({ belt_id, lane, reason: "taker_spacing_unknown" }));
        // Without output routing, judged graph coverage cannot change which lanes are treated as drops.
        if (config.output_lines === undefined && config.output_belt === undefined) {
            const dropped = new Set(droppedOntoSharedLanes(config).map(({ belt_id, lane }) => `${belt_id}/${lane}`));
            for (const { belt_id, lane, role } of shared) {
                if (role !== "output" && dropped.has(`${belt_id}/${lane}`)) {
                    unchecked_build_facts.push({ belt_id, lane, reason: "build_drops_onto_belt" });
                }
            }
        }
        return { modelled: modelLanesOf(config).filter(lane => lane.shared), shared, unchecked_build_facts,
            copies_trials_enabled: config.overrides?.disturbance_trials_on_copies !== false };
    } catch {
        return "unknown";
    }
}
