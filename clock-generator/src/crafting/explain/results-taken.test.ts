import { expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { itemRef } from "../../data/item-ref";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import type { StockRecording } from "../wake-ups/machine-stock";
import { resultTakersOf, resultsTakenOf } from "./results-taken";

const chest = (id: number) => ({ type: "chest", id });

/** Whether two inserters of these stack sizes, which take `items` of recycled cliff explosives out of a car, took too few when they took `taken` over 80 crafts */
async function isShort(sizes: [number, number], items: string[], taken: number): Promise<boolean> {
    const taker = (id: number, stack_size: number, filters: string[]) =>
        ({ id, source: chest(3), sink: chest(2), prototype: "bulk-inserter", quality: "legendary", stack_size, filters: filters.map(name => itemRef(name)) });
    const others = ["barrel", "explosives", "calcite", "grenade"].filter(name => !items.includes(name));
    const config = await parseConfig(JSON.stringify({
        setpoint: { item: itemRef("cliff-explosives"), items_per_second: 1, copies: 1, counts: "destroyed" },
        machines: [{ id: 1, recipe: itemRef("cliff-explosives-recycling"), productivity: 0, crafting_speed: 1, prototype: "recycler", result_target: chest(3) }],
        belts: [],
        chests: [
            { type: "infinity-chest", id: 1, item_filter: [{ item_name: itemRef("cliff-explosives"), request_count: 100 }] },
            { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
            { type: "car", id: 3 },
        ],
        inserters: [
            { id: 1, source: chest(1), sink: { type: "machine", id: 1 }, stack_size: 1 },
            ...sizes.map((size, at) => taker(2 + at, size, items)),
            ...others.map((name, at) => taker(4 + at, 12, [name])),
        ],
    }));
    // a craft every 60 ticks, and everything that was taken is dropped at once
    const stock = {
        machines: [{ machine_id: "machine:1", crafts_started: Array.from({ length: 4801 }, (_, tick) => Math.floor(tick / 60)), outputs: [] }],
        inserters: [{ inserter_id: "inserter:2", held: Array.from({ length: 4801 }, (_, tick) => (tick < 2000 ? taken : 0)) }],
    } as unknown as StockRecording;
    const [{ takers }] = resultsTakenOf(stock, resultTakersOf(createEntityRegistryFromConfig(config)), 1, 480);
    return takers.find(it => it.inserter_ids.length === 2)!.short;
}

it("the inserters that take results may each be off by what their own hand holds of them", async () => {
    // 80 crafts give 20 barrels and 200 explosives, of which a window cycle is a tenth
    // a hand of 12 holds 10 barrels: two of them may be 20 off
    expect(await isShort([12, 12], ["barrel"], 0)).toBe(false);
    // hands of 10 and 12 explosives: 220 less 22 and 22
    for (const sizes of [[10, 12], [12, 10]] as [number, number][]) {
        expect([await isShort(sizes, ["barrel", "explosives"], 175), await isShort(sizes, ["barrel", "explosives"], 176)]).toEqual([true, false]);
    }
});
