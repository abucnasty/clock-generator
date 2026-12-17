import { beforeAll, describe, expect, it } from "vitest";
import { variantJobs } from "../../tests/game/builds/variant-jobs";
import type { Config } from "../config";
import { generateClockAlternatives, type ClockAlternativesResult } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";

/**
 * FIO-6 on Inserter crafting 220 (the 240 sample at 2.75 copies on infinite ends): its partial copy holds every machine
 * and inserter of the config, 0.75 rounding up to every taker on its lanes, so the core judges it as a full copy. Each
 * stable clock's verdict of the copies, as on master 7fb26ae04 (and with the sample's map positions, measured equal in
 * FIO-6's Step 0); Find (cut 12) picks euclidean_swings, which the partial copy never held back.
 */
const LANES = ["1/1", "1/2", "2/1", "2/2", "4/1", "4/2"];
const AT_BASE: Record<string, object> = {
    euclidean_swings: { survives: true, lanes: LANES, expected_output_items: 32, recovered_after_window_cycles: 54 },
    euclidean_swings_per_hand: { survives: true, lanes: LANES, expected_output_items: 32, recovered_after_window_cycles: 54 },
    round_robin_polling_swings_4: { survives: true, lanes: LANES, expected_output_items: 64, recovered_after_window_cycles: 27 },
    round_robin_polling_swings_4_per_hand: { survives: true, lanes: LANES, expected_output_items: 64, recovered_after_window_cycles: 27 },
    coordinated_sources: { survives: true, lanes: LANES, expected_output_items: 64, recovered_after_window_cycles: 27 },
};

const onCopiesOf = (result: ClockAlternativesResult) => Object.fromEntries(result.alternatives
    .filter(clock => clock.verdict === "stable").map(clock => [clock.id, clock.assessment.disturbance_trial?.on_copies]));

describe("Inserter crafting 220, whose partial copy holds every output inserter", () => {
    let config: Config;
    let positioned: ClockAlternativesResult;
    let unpositioned: ClockAlternativesResult;

    beforeAll(async () => {
        config = await variantJobs().find(job => job.name === "INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS")!.config();
        positioned = generateClockAlternatives(config, { logger: quiet });
        unpositioned = generateClockAlternatives({ ...config, inserters: config.inserters.map(({ position: _p, ...inserter }) => inserter) }, { logger: quiet });
    });

    it("with its record config, now with positions, keeps every verdict of the copies: none is left unjudged, so Find keeps euclidean_swings (pending cut 12)", () => {
        expect(onCopiesOf(positioned)).toEqual(AT_BASE);
        expect(positioned.alternatives[positioned.selected_index].id).toBe("coordinated_sources");
    });

    it("without positions keeps its base verdicts, each labelled copy membership assumed: no new recovery credit, no copy left unjudged", () => {
        expect(onCopiesOf(unpositioned)).toEqual(Object.fromEntries(Object.entries(AT_BASE).map(([id, verdict]) => [id, { ...verdict, copy_membership_assumed: true }])));
        expect(unpositioned.alternatives[unpositioned.selected_index].id).toBe("coordinated_sources");
    });
});
