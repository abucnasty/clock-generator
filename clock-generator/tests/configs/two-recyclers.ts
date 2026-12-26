import { ConfigSchema } from "../../src/config/schema";
import { itemRef } from "../../src/data/item-ref";

const chest = (id: number) => ({ type: "chest", id }), machine = (id: number) => ({ type: "machine", id });
const CIRCUIT = itemRef("electronic-circuit"), RESULTS = [itemRef("iron-plate"), itemRef("copper-cable")];

export interface Recycler {
    readonly id: 1 | 2;
    readonly crafting_speed: number;
    readonly productivity?: number;
    /** The stack size of the inserter that feeds it: its hand of circuits (default 16) */
    readonly hand?: number;
}

/**
 * Two recyclers, in the given order of the list, that destroy circuits and place the results into car 2, which one inserter
 * empties; with `own_cars` recycler 2 places into car 4, which has an inserter of its own
 */
export function twoRecyclers(recyclers: readonly Recycler[], items_per_second: number, own_cars = false) {
    const carOf = (id: number) => own_cars && id === 2 ? 4 : 2;
    const legendary = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
    const feeding = (id: number, hand = 16) => ({ id, source: chest(1), sink: machine(id), ...legendary, stack_size: hand });
    const emptying = (id: number, car: number) => ({ id, source: chest(car), sink: chest(3), prototype: "bulk-inserter", quality: "legendary", stack_size: 12, filters: RESULTS });
    return ConfigSchema.parse({
        format: 2, setpoint: { item: CIRCUIT, items_per_second, copies: 1, counts: "destroyed" },
        machines: recyclers.map(({ id, crafting_speed, productivity = 0 }) =>
            ({ id, recipe: itemRef("electronic-circuit-recycling"), prototype: "recycler", crafting_speed, productivity, result_target: chest(carOf(id)) })),
        belts: [],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: CIRCUIT, request_count: 100 }] }, { id: 2, type: "car" },
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, ...(own_cars ? [{ id: 4, type: "car" }] : [])],
        inserters: [feeding(1, recyclers.find(r => r.id === 1)?.hand), feeding(2, recyclers.find(r => r.id === 2)?.hand),
            emptying(3, 2), ...(own_cars ? [emptying(4, 4)] : [])],
    });
}
