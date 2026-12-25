import { describe, expect, it } from "vitest";
import { PART_COPY_220_ON_COPIES } from "../../../tests/game/builds/job-checks/variants";
import { recordedClockOf } from "../../../tests/configs/recorded-clock";
import { variantJobs } from "../../../tests/game/builds/variant-jobs";
import { copiesDisturbanceTrial } from "../shared-lanes/shared-lane-trial";
import { quiet } from "../generate-blueprint-test-helpers";

/**
 * FIO-6 on Inserter crafting 220 (the 240 sample at 2.75 copies on infinite ends) with its takers' positions taken off: the
 * partial copy holds every machine and inserter of the config, 0.75 rounding up to every taker on its lanes, so the core judges
 * it as a full copy. The record job (with positions) checks the same verdicts (job-checks/variants.ts); without positions the
 * verdict is labelled "copy membership assumed", with no new recovery credit and no copy left unjudged.
 */
describe("Inserter crafting 220 without positions, whose partial copy holds every output inserter", () => {
    const JOB = "INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS";

    it("keeps the record job's verdict of the copies on its selected clock, labelled copy membership assumed", async () => {
        const config = await variantJobs().find(job => job.name === JOB)!.config();
        const { id, windows, window_cycle_ticks } = recordedClockOf(`variants-${JOB}`);
        const trial = (on: typeof config) => copiesDisturbanceTrial(on, windows, window_cycle_ticks, 64, quiet);
        expect(trial(config)).toEqual(PART_COPY_220_ON_COPIES[id]);
        expect(trial({ ...config, inserters: config.inserters.map(inserter => ({ ...inserter, position: undefined })) }))
            .toEqual({ ...PART_COPY_220_ON_COPIES[id], copy_membership_assumed: true });
    });
});
