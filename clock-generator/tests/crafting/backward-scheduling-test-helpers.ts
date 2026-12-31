import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import type { ClockAlternative, ClockAlternativesResult } from "../../src/crafting/alternatives/alternatives-types";
import * as strategy from "../../src/crafting/candidates/backward-scheduling";
import { CodedError, reasonOf } from "../../src/crafting/run-log/maker-log";

/** Has Backward Scheduling make no clock until its mock is restored: for a test of what the strategies before it make and select */
export function withoutBackwardScheduling() {
    return vi.spyOn(strategy, "backwardSchedulingClocks").mockImplementation(() => {
        throw new CodedError("No clock in this test.", reasonOf("no_search_pick", { search: "backward-scheduling" }));
    });
}

/** The same for every test of a file whose subject is the strategies before it. A `beforeAll` behind `vi.restoreAllMocks` takes it out again itself. */
export function leaveOutBackwardScheduling(): void {
    beforeAll(() => { withoutBackwardScheduling(); });
    beforeEach(() => { withoutBackwardScheduling(); });
    afterAll(() => { withoutBackwardScheduling().mockRestore(); });
}

/** Whether a clock is not one of Backward Scheduling, which plans its windows without the build's other strategies */
export const isOfAnotherStrategy = ({ id }: { id: string }): boolean => !/^backward_scheduling(_\d+)?$/.test(id);

/** The same generation with only the clocks of the other strategies in its list */
export function ofOtherStrategies<T extends ClockAlternativesResult>(generated: T): T {
    return { ...generated, alternatives: generated.alternatives.filter(isOfAnotherStrategy) };
}

/** The clock that a generation selected before Backward Scheduling ran: the best of the others in its order */
export function selectedBeforeLastStep({ alternatives, order }: Pick<ClockAlternativesResult, "alternatives" | "order">): ClockAlternative {
    return order.map(index => alternatives[index]).find(isOfAnotherStrategy)!;
}
