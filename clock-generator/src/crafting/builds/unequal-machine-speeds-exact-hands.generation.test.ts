import "../../data/factorio-data-file";
import { expect, it } from "vitest";
import { ConfigSchema } from "../../config";
import { generateClockAlternatives } from "../alternatives/alternatives";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const n = (name: string) => ({ name, quality: "normal" });
const chest = (id: number) => ({ type: "chest", id }), machine = (id: number) => ({ type: "machine", id });

// two machines of unequal speed that make one item together, each with an inserter in and out: only a clock planned with
// exact hands holds the rate
it.each([
    { item: "iron-gear-wheel", ingredient: "iron-plate", speeds: [1, 3], hand: 12, rate: 7.2 },
    { item: "iron-gear-wheel", ingredient: "iron-plate", speeds: [1, 3], hand: 12, rate: 7.6 },
    { item: "copper-cable", ingredient: "copper-plate", speeds: [1, 4], hand: 4, rate: 18 },
    { item: "copper-cable", ingredient: "copper-plate", speeds: [1, 4], hand: 4, rate: 19 },
])("recommends a stable clock for $item at $rate a second on speeds $speeds with hands of $hand", ({ item, ingredient, speeds, hand, rate }) => {
    const arm = (id: number, source: object, sink: object) =>
        ({ id, source, sink, prototype: "stack-inserter", quality: "legendary", stack_size: hand });
    const config = ConfigSchema.parse({
        format: 2,
        setpoint: { item: n(item), items_per_second: rate, copies: 1 },
        machines: speeds.map((crafting_speed, at) =>
            ({ id: at + 1, recipe: n(item), prototype: "assembling-machine-3", crafting_speed, productivity: 0 })),
        belts: [],
        chests: [
            { id: 1, type: "infinity-chest", item_filter: [{ item_name: n(ingredient), request_count: 100 }] },
            { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [arm(1, chest(1), machine(1)), arm(2, chest(1), machine(2)), arm(3, machine(1), chest(2)), arm(4, machine(2), chest(2))],
    });
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    const recommended = alternatives[selected_index];

    expect(recommended.verdict).toBe("stable");
    expect(recommended.assessment.items_per_second).toBeCloseTo(rate, 9);
    const ids = alternatives.map(it => it.id);
    expect(ids).toContainEqual(expect.stringContaining("_exact_hands"));
    expect(ids).toEqual([...new Set(ids)]);
});
