import { expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { quiet } from "../generate-blueprint-test-helpers";
import { runBuild } from "./unclocked-run-build";

const item = (name: string) => ({ name, quality: "normal" });
const chest = (id: number) => ({ type: "chest", id });
const machine = { type: "machine", id: 1 };
const endless = (id: number, ...names: string[]) => ({ id, type: "infinity-chest", item_filter: names.map(name => ({ item_name: item(name), request_count: 100 })) });

// Barrels stack to 10. They go through chest 2, whose one slot never holds the 16 items of the inserter's stack size, into chest 3 at the machine
it("an inserter takes a hand of barrels out of a chest that holds no more than that", async () => {
    const config = await parseConfig(JSON.stringify({
        setpoint: { item: item("cliff-explosives"), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: item("cliff-explosives"), productivity: 0, crafting_speed: 16, prototype: "assembling-machine-3" }],
        belts: [],
        chests: [
            endless(1, "barrel"), endless(5, "explosives", "grenade", "calcite"),
            { id: 2, type: "buffer-chest", storage_size: 1, item_filter: item("barrel") },
            { id: 3, type: "buffer-chest", storage_size: 4, item_filter: item("barrel") },
            { id: 4, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { id: 1, source: chest(1), sink: chest(2), stack_size: 16 },
            { id: 2, source: chest(2), sink: chest(3), stack_size: 16 },
            { id: 3, source: chest(3), sink: machine, stack_size: 16 },
            ...["explosives", "grenade", "calcite"].map((name, at) => ({ id: 4 + at, source: chest(5), sink: machine, stack_size: 16, filters: [item(name)] })),
            { id: 7, source: machine, sink: chest(4), stack_size: 16 },
        ],
    }));
    const run = runBuild(config, { logger: quiet, simulate_window_cycles: 4, machine_stock: true, factorio_states: false, record_histories: false });
    const { held } = run.machine_stock!.inserters.find(it => it.inserter_id === "inserter:2")!;
    expect([...new Set(held)].sort((a, b) => a - b)).toEqual([0, 10]);
});
