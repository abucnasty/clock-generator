import { expect, it } from "vitest";
import { twoRecyclers, type Recycler } from "../../../tests/configs/two-recyclers";
import { generateQuietClockAlternatives } from "../alternatives/alternatives";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

it("two recyclers of unlike speed that fill one car give every clock the same wakeups in either order", () => {
    const wakeupsOf = (recyclers: Recycler[]) => generateQuietClockAlternatives(twoRecyclers(recyclers, 3)).alternatives
        .map(clock => [clock.label, clock.assessment.wake_ups_per_minute]);
    const clocks = wakeupsOf([{ id: 1, crafting_speed: 1 }, { id: 2, crafting_speed: 0.6 }]);
    expect(clocks.length).toBeGreaterThan(1);
    expect(wakeupsOf([{ id: 1, crafting_speed: 0.6 }, { id: 2, crafting_speed: 1 }])).toEqual(clocks);
    expect(wakeupsOf([{ id: 2, crafting_speed: 0.6 }, { id: 1, crafting_speed: 1 }])).toEqual(clocks);
});
