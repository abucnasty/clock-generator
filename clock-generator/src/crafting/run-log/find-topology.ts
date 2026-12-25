import type { Config } from "../../config";
import { sharedLanesOf } from "../shared-lanes/checked-lanes-types";
import type { FindTopology } from "../search";
import { modelLanesOf } from "../shared-lanes/shared-lane-lanes";

export function findTopologyOf(config: Config): FindTopology {
    try {
        // The copies trial reads these same modelled lanes before it lays them out with the judging feeders.
        return { modelled: modelLanesOf(config).filter(lane => lane.shared), shared: sharedLanesOf(config),
            copies_trials_enabled: config.overrides?.disturbance_trials_on_copies !== false };
    } catch {
        return "unknown";
    }
}
