// What the tightening of the selected clock (tighten-verified-clock.ts) must keep. Shared by the generation tests of the tightening.
import { expect } from "vitest";
import { tightenSelectedInputOf } from "../../src/crafting/alternatives/alternatives-tasks";
import type { ClockAlternative } from "../../src/crafting/alternatives/alternatives-types";
import { deciderGroupsOf } from "../../src/crafting/installation";

const plannedDecidersOf = (clock: ClockAlternative, before: ClockAlternative) => {
    // a clock with no wake-up is not tightened again, so it has no input of its own: its wiring is the one of the clock before
    const input = tightenSelectedInputOf(clock) ?? tightenSelectedInputOf(before)!;
    return deciderGroupsOf(clock.result.clock_windows, input.wired_inserters, input.unplanned_inserter_clocks);
};

/** Checks that the tightened clock is stable and has fewer wake-ups, with other windows, and as many deciders and signals as before. */
export function expectNarrowed(untightened: ClockAlternative, tightened: ClockAlternative): void {
    expect(tightened.verdict).toBe("stable");
    expect(tightened.result.clock_windows).not.toEqual(untightened.result.clock_windows);
    expect(tightened.assessment.wake_ups_per_minute).not.toBeNull();
    expect(tightened.assessment.wake_ups_per_minute!).toBeLessThan(untightened.assessment.wake_ups_per_minute!);
    const planned = plannedDecidersOf(untightened, untightened).length;
    expect(planned).toBeGreaterThan(0);
    expect(plannedDecidersOf(tightened, untightened)).toHaveLength(planned);
    expect(tightened.deciders).toBe(untightened.deciders);
    expect(untightened.assessment.signals_per_minute).toBeGreaterThan(0);
    expect(tightened.assessment.signals_per_minute).toBe(untightened.assessment.signals_per_minute);
}
