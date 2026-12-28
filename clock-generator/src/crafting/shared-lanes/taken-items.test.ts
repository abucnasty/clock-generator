import { describe, expect, it } from "vitest";
import { ConfigSchema, type Config } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { automationRow } from "../../test-data/automation-row";
import { quiet } from "../generate-blueprint-test-helpers";
import { judgeSharedLanes } from "./shared-lane-verdict";
import { sharedLaneRunsOf } from "./shared-lane-layout";

const recipe = (name: string) => ({ name, quality: "normal" });
const lane = (name: string | null) => ({ ingredient: name === null ? null : itemRef(name), stack_size: 4 });

/** One and a half copies of electronic circuits, iron on lane 1 and copper on lane 2 of the belt they share */
function circuits(iron: object = {}, copper: object = {}): Config {
    const inserter = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
    const machine = { prototype: "assembling-machine-3", crafting_speed: 10, productivity: 0 };
    return ConfigSchema.parse({
        setpoint: { item: itemRef("electronic-circuit"), items_per_second: 3, copies: 1.5, copy_offset: { x: 9, y: 0 } },
        machines: [{ id: 1, recipe: recipe("electronic-circuit"), ...machine }, { id: 2, recipe: recipe("copper-cable"), ...machine }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-plate"), lane("copper-plate")], flow_direction: 4 },
            { id: 2, type: "turbo-transport-belt", lanes: [lane("electronic-circuit"), lane(null)] }],
        chests: [],
        inserters: [
            { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, ...inserter, position: { x: 0.5, y: 0.5 }, ...iron },
            { id: 2, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 }, ...inserter, position: { x: 4.5, y: 0.5 }, ...copper },
            { id: 3, source: { type: "machine", id: 2 }, sink: { type: "machine", id: 1 }, ...inserter },
            { id: 4, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, ...inserter },
        ],
    }) as Config;
}

/** Round Robin Polling's clock of the circuits, which holds on one copy */
const windows = {
    "inserter:1": [{ start: 14, end: 41 }], "inserter:2": [{ start: 58, end: 96 }], "inserter:3": [{ start: 42, end: 83 }], "inserter:4": [{ start: 0, end: 24 }],
};
const only = (name: string) => ({ filters: [itemRef(name)] });

/** The takers of each lane of the first layout, copy by copy */
const takersOf = (config: Config) => sharedLaneRunsOf(config).readings[0].layouts[0].rows
    .map(row => `${row.belt_id}/${row.lane}: ${row.takers.map(taker => `${taker.copy} ${taker.inserter_id}`).join(", ")}`);

describe("the inserters the check of the shared lanes counts on a lane", () => {
    it.each([
        ["whitelists", circuits(only("iron-plate"), only("copper-plate"))],
        ["blacklists", circuits({ ...only("copper-plate"), filter_mode: "blacklist" }, { ...only("iron-plate"), filter_mode: "blacklist" })],
    ])("are those whose machine needs its item: the rows, the layouts and the verdict are those of the build with %s", (_, filtered) => {
        const bare = circuits();
        expect(takersOf(bare)).toEqual(["1/1: 0 inserter:1, 1 inserter:1", "1/2: 0 inserter:2, 1 inserter:2"]);
        const layoutsOf = (config: Config) => sharedLaneRunsOf(config).readings.map(reading => reading.layouts);
        expect(layoutsOf(bare)).toEqual(layoutsOf(filtered));
        const judged = judgeSharedLanes(bare, windows, 480, quiet);
        expect(judged).toMatchObject({ losses: [], simulated: true });
        expect(judged).toEqual(judgeSharedLanes(filtered, windows, 480, quiet));
    });

    it("are on both lanes where the machine needs both items", () => {
        const row = automationRow({ machines: 2, pitch: 9, copies: 1.5, copy_offset: { x: 18, y: 0 } });
        const takers = "0 inserter:1, 0 inserter:3, 1 inserter:1";
        expect(takersOf(row)).toEqual([`1/1: ${takers}`, `1/2: ${takers}`]);
    });

    it("are on both lanes where both carry the one item the machine needs", () => {
        const config = circuits();
        const iron_belt = { ...config.belts[0], lanes: [config.belts[0].lanes[0], config.belts[0].lanes[0]] };
        const copper_belt = { ...config.belts[0], id: 3, lanes: [config.belts[0].lanes[1], config.belts[0].lanes[1]] };
        const inserters = config.inserters.map(it => it.id === 2 ? { ...it, source: { ...it.source, id: 3 } } : it);
        const both = { ...config, belts: [iron_belt, config.belts[1], copper_belt], inserters } as Config;
        expect(takersOf(both)).toEqual(["1/1: 0 inserter:1, 1 inserter:1", "1/2: 0 inserter:1, 1 inserter:1",
            "3/1: 0 inserter:2, 1 inserter:2", "3/2: 0 inserter:2, 1 inserter:2"]);
    });
});
