import "../../data/factorio-data-file";
import { expect, it } from "vitest";
import { ConfigSchema } from "../../config";
import { generateClockAlternatives } from "../alternatives/alternatives";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const n = (name: string) => ({ name, quality: "normal" });
const chest = (id: number) => ({ type: "chest", id }), machine = (id: number) => ({ type: "machine", id });
const arm = (id: number, source: object, sink: object) =>
    ({ id, source, sink, prototype: "stack-inserter", quality: "legendary", stack_size: 16 });

/** The recommended clock of two machines that make 12 copper cables a second together, each with an inserter in and out */
function recommendedCable(...speeds: [number, number]) {
    const config = ConfigSchema.parse({
        format: 2,
        setpoint: { item: n("copper-cable"), items_per_second: 12, copies: 1 },
        machines: speeds.map((crafting_speed, at) =>
            ({ id: at + 1, recipe: n("copper-cable"), prototype: "assembling-machine-3", crafting_speed, productivity: 0 })),
        belts: [],
        chests: [
            { id: 1, type: "infinity-chest", item_filter: [{ item_name: n("copper-plate"), request_count: 100 }] },
            { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [arm(1, chest(1), machine(1)), arm(2, chest(1), machine(2)), arm(3, machine(1), chest(2)), arm(4, machine(2), chest(2))],
    });
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    return alternatives[selected_index];
}

it("opens the output of a machine of twice the speed twice as often, with no more wakeups than two equal machines", () => {
    const unequal = recommendedCable(1, 2), equal = recommendedCable(1.5, 1.5);
    const { "inserter:3": slow, "inserter:4": fast } = unequal.result.clock_windows;

    expect(unequal).toMatchObject({ verdict: "stable", assessment: { items_per_second: 12 } });
    expect(fast).toHaveLength(2 * slow.length);
    expect(unequal.assessment.wake_ups_per_minute).toBeLessThanOrEqual(equal.assessment.wake_ups_per_minute!);
});
