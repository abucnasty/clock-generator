import { expect, it } from "vitest";
import { pastedOneItem } from "../../../tests/import/paste-clock/one-item";
import { ConfigSchema } from "../../config/schema";
import { generateQuietClockAlternatives } from "../../crafting/alternatives/alternatives";
import { itemRef } from "../../data/item-ref";

/** The selected clock of a gear assembler that takes plates from one lane of a moving turbo belt */
function selectedClock(paste: Omit<Parameters<typeof pastedOneItem>[0], "output_hand">, items_per_second: number, crafting_speed: number, output_hand: number) {
    const build = pastedOneItem({ ...paste, output_hand });
    const { alternatives, selected_index } = generateQuietClockAlternatives(ConfigSchema.parse({
        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second, copies: 1 },
        machines: build.machines.map(machine => ({ ...machine, crafting_speed })),
        belts: build.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({ ...lane, lane_end: { kind: "infinite" } })) })),
        inserters: build.inserters, chests: build.chests,
    }));
    return alternatives[selected_index];
}

// The recorded inserters, always on, take 685.7 plates in 600 ticks and 171.4 in 600 ticks. The gears need 768 and 180
it.each([
    ["legendary", "stack-inserter", "bend-right-open-side", "far", 38.4, 40, 8],
    ["rare", "fast-inserter", "bend-right-upstream", "near", 9, 5, 6],
] as const)("a %s %s at %s, %s lane, holds no rate above what the recorded inserter takes", (quality, prototype, place, lanes, rate, speed, output_hand) => {
    expect(selectedClock({ quality, prototype, place, lanes }, rate, speed, output_hand).verdict).toBe("unstable");
});

it("makes a clock of 32 gears a second that holds with the stacks where the bend has them", () => {
    const clock = selectedClock({ quality: "legendary", prototype: "stack-inserter", place: "bend-right-upstream", lanes: "near" }, 32, 20.8, 8);
    expect(clock.verdict).not.toBe("unstable");
    expect(clock.result.stability_check).toMatchObject({ holds: true, actual_output_items: 32, as_built: { holds: true } });
    // the clock from stacks at 0 repeats in 45 ticks, and loses at the bend
    expect(clock.result.simulation_duration.ticks).toBe(60);
});

it("keeps the clock beside a straight belt", () => {
    const clock = selectedClock({ quality: "epic", prototype: "bulk-inserter", place: "straight", lanes: "near" }, 27, 17.55, 12);
    expect(clock.result.simulation_duration.ticks).toBe(80);
    expect(clock.result.clock_windows).toEqual({ "inserter:1": [{ start: 1, end: 77 }], "inserter:2": [{ start: 3, end: 24 }] });
});
