import { releaseReturnWitnessInterning } from "../assessment";
import type { Logger } from "../../common/logger";
import type { Config } from "../../config";
import { runAlternativeOf } from "../alternatives/alternatives-run-one";
import { withoutFindPreview } from "../run-log/find-production-preview";
import { laneCheckObserved } from "../shared-lanes/lane-check-observer";
import { makerLogOn } from "../run-log/maker-log";
import { currentRunMemo } from "../plan/run-backend";
import { stagedCaptureOn } from "../alternatives/staged-capture";
import { withTickMaker } from "../run-log/tick-ledger";
import type { AlternativeDefinition } from "../alternatives/alternatives-types";
import { KEPLER_RULE } from "../clock/clock-strategy";
import { catalogRowOf } from "../clock/strategy-catalog";

/** Only the explicit comparison invokes this definition directly through runAlternativeOf. */
export function keplerDefinition(run: AlternativeDefinition["run"]): AlternativeDefinition {
    const row = catalogRowOf({ id: KEPLER_RULE, tuning_method: "calculated" });
    return { id: KEPLER_RULE, strategy: KEPLER_RULE, label: row.name, description: row.definition, run };
}

/** Caller owns the independent backend session and outer ledger. Never join an ordinary generation. */
export function assessKepler(config: Config, logger: Logger, run: AlternativeDefinition["run"]) {
    if (currentRunMemo() || stagedCaptureOn() || makerLogOn() || laneCheckObserved()) {
        throw Error("Comparison cannot run inside ordinary generation");
    }
    try {
        return withoutFindPreview(() => withTickMaker(KEPLER_RULE, () =>
            runAlternativeOf(keplerDefinition(run), config, logger, undefined, new Set(), new Map())));
    } finally {
        releaseReturnWitnessInterning();
    }
}
