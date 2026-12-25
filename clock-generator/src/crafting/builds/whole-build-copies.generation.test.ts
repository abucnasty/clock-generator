import { describe, expect, it } from "vitest";
import { threeCopiesOnLine, TWO_SWINGS } from "../../../tests/configs/whole-build-clocks";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { quiet } from "../generate-blueprint-test-helpers";

// Three copies of a build of three of the automation science assemblers, the copies 27 tiles apart, on the output line of the
// scaffold: the row of nine of "a whole build of nine identical assemblers, clocked as given" (whole-build.generation.test.ts) in
// copies. The clock Coordinated Sources selects on it is checked there as given.
describe("a whole build of nine identical assemblers, clocked as given", () => {
    it("works with copies of a build that itself holds like assemblers: the copies and the inserters of a copy are both spaced", () => {
        const { context } = planClockAlternatives(threeCopiesOnLine(), { logger: quiet });
        const clock = runClockAlternativeTask(threeCopiesOnLine(), context, "swings-2", { logger: quiet })!.alternatives.find(alternative => alternative.id === TWO_SWINGS)!;
        // the losses of the row of nine in one copy, on the second inserter of the first copy
        expect(clock.assessment.shared_lane_losses?.map(loss => "copy" in loss ? [loss.copy, loss.inserter_id, loss.item.name, loss.swings, loss.alone_swings] : loss.kind))
            .toEqual([[1, 3, "copper-plate", 214, 245], [1, 3, "iron-gear-wheel", 215, 245]]);
    });
});
