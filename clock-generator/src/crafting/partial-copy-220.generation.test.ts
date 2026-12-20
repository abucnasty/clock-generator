import { beforeAll, describe, expect, it } from "vitest";
import { PART_COPY_220_ON_COPIES } from "../../tests/game/builds/job-checks/variants";
import { variantJobs } from "../../tests/game/builds/variant-jobs";
import { generateClockAlternatives } from "./alternatives";
import { type ClockAlternativesResult } from "./alternatives-types";
import { quiet } from "./generate-blueprint-test-helpers";

/**
 * FIO-6 on Inserter crafting 220 (the 240 sample at 2.75 copies on infinite ends) with its takers' positions taken off: the
 * partial copy holds every machine and inserter of the config, 0.75 rounding up to every taker on its lanes, so the core judges
 * it as a full copy. The record job (with positions) checks the same verdicts (job-checks/variants.ts); without positions each
 * is labelled "copy membership assumed", with no new recovery credit and no copy left unjudged. Find (cut 12) keeps its clock.
 */
describe("Inserter crafting 220 without positions, whose partial copy holds every output inserter", () => {
    let unpositioned: ClockAlternativesResult;

    beforeAll(async () => {
        const config = await variantJobs().find(job => job.name === "INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS")!.config();
        unpositioned = generateClockAlternatives({ ...config, inserters: config.inserters.map(inserter => ({ ...inserter, position: undefined })) }, { logger: quiet });
    });

    it("keeps the record job's verdicts of the copies, each labelled copy membership assumed, and its selection", () => {
        expect(Object.fromEntries(unpositioned.alternatives.filter(clock => clock.verdict === "stable")
            .map(clock => [clock.id, clock.assessment.disturbance_trial?.on_copies])))
            .toEqual(Object.fromEntries(Object.entries(PART_COPY_220_ON_COPIES).map(([id, verdict]) => [id, { ...verdict, copy_membership_assumed: true }])));
        expect(unpositioned.alternatives[unpositioned.selected_index].id).toBe("coordinated_sources");
    });
});
