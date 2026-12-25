import { beforeAll, describe, expect, it } from "vitest";
import { automationRow } from "../../test-data/automation-row";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { quiet } from "../generate-blueprint-test-helpers";

/** The 72-tick clock of two output swings each output cycle: outputs open 2-14 and inputs 29-52, a clock the game fails at 9 tiles */
const TWO_SWINGS = "takt_batches_observed_swings_2";

/** The clock of two output swings alone, of the row with its assemblers `pitch` tiles apart */
function twoSwingsAt(pitch: number) {
    const config = automationRow({ machines: 9, pitch, distinct: true });
    const { context } = planClockAlternatives(config, { logger: quiet });
    return runClockAlternativeTask(config, context, "swings-2", { logger: quiet })!.alternatives.find(alternative => alternative.id === TWO_SWINGS)!;
}

// nine automation science assemblers of one copy, each at a crafting speed of its own (so the build is no copies of one
// assembler), their input inserters on one belt 9 or 6 tiles apart: the check of the input lanes runs from the inserters'
// positions. In the game the 9-tile row falls short on this clock: the second input finds the gap the first one's pickup
// made 72 ticks earlier (9 tiles of a turbo belt); the 6-tile row holds.
describe("the input-lane check from the positions of one copy's inserters", () => {
    let nine: ReturnType<typeof twoSwingsAt>;
    let six: ReturnType<typeof twoSwingsAt>;
    beforeAll(() => {
        nine = twoSwingsAt(9);
        six = twoSwingsAt(6);
    });
    const lanes = (clock: typeof nine) => clock.checked_lanes?.rows.map(row => `${row.belt_id}/${row.lane} ${row.state.kind}`);

    it("finds the second input short at 9 tiles on the 72-tick clock, which is unstable", () => {
        expect(nine.result.simulation_duration.ticks).toBe(72);
        expect(nine.verdict).toBe("unstable");
        expect(nine.assessment.shared_lane_losses?.map(loss => "inserter_id" in loss ? `${loss.inserter_id} ${loss.item.name} ${loss.swings}/${loss.alone_swings} copy ${loss.copy} of ${loss.copies}` : loss.kind))
            .toEqual(["3 copper-plate 214/245 copy 1 of 1", "3 iron-gear-wheel 215/245 copy 1 of 1"]);
        expect(lanes(nine)).toEqual(["1/1 short", "1/2 short", "2/1 rate_fits", "2/2 rate_fits"]);
    });

    it("holds at 6 tiles on the same clock, which is stable", () => {
        expect(six.result.clock_windows).toEqual(nine.result.clock_windows);
        expect(six.verdict).toBe("stable");
        expect(lanes(six)).toEqual(["1/1 holds", "1/2 holds", "2/1 rate_fits", "2/2 rate_fits"]);
    });
});
