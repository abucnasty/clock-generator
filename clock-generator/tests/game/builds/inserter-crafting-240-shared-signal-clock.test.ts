import {afterEach, expect, test, vi} from "vitest";
import {recipeRef} from "../../../src/data/item-ref";
import { HarnessSession } from "../../../src/harness/factorio-harness";
import { HarnessOptions } from "../../../src/harness/factorio-harness-checks";
import {parseRecording, type Recording} from "../../../src/verification/recording";
import {
    assertOneCopyHardware,
    assertOwnClockHardware,
    inserterCraftingClockCases,
    inserterCraftingClockScenario,
} from "./inserter-crafting-240-shared-signal-clock-fixtures";
import {capturePickupClockScenario} from "./pickup-clock-capture";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

test("the inserter crafting capture passes the product name to the Lua probe", async () => {
    for (const name of ["FACTORIO_PATH", "FACTORIO_HARNESS_SAVE", "BELT_CLOCK_REPLAY_DIR",
        "BELT_CLOCK_GENERATION_DIR", "BELT_CLOCK_GENERATION_ONLY", "BELT_SPEED_CAPTURE_DIR"]) {
        vi.stubEnv(name, undefined);
    }
    vi.stubEnv("CLOCK_RECORDING_CACHE", "off");
    const stopped = new Error("reached the Factorio launch");
    const launch = vi.spyOn(HarnessSession, "start").mockRejectedValue(stopped);
    const variant = inserterCraftingClockCases().find(entry => entry.name === "hand-made-clock-three-copies")!;

    await expect(capturePickupClockScenario(await inserterCraftingClockScenario(variant))).rejects.toBe(stopped);

    expect(launch).toHaveBeenCalledTimes(1);
    const source = (launch.mock.calls[0][0] as HarnessOptions).lua!;
    const literal = /local options = helpers\.json_to_table\(\[(=*)\[([\s\S]*?)\]\1\]\)/.exec(source)!;
    expect(JSON.parse(literal[2])).toMatchObject({item: "inserter", recipes: ["inserter"]});
});

test.each(["prototype names", "format 2 references"] as const)(
    "the one-copy hardware check accepts recordings with recipe %s",
    async representation => {
        const variant = inserterCraftingClockCases().find(entry => entry.backed_up_one_copy)!;
        const config = await (await inserterCraftingClockScenario(variant)).config();
        const machines = config.machines.map(({id, recipe, crafting_speed, productivity}) => ({
            id, recipe: representation === "prototype names" ? recipe.name : recipe, crafting_speed, productivity,
        }));
        assertOneCopyHardware(hardwareRecording(machines, config.inserters), config);
    },
);


// The machines and non-chest inserters from the three-copy scaffold's recording.
const three_copy_machines = [
    [[1, 5, 7, 8, 11, 13, 14, 17], "iron-plate", 86.1655, 50],
    [[2, 6, 12, 18, 19, 20, 23, 24], "iron-plate", 91.875, 50],
    [[3, 9], "iron-gear-wheel", 44.921875, 100],
    [[4, 10, 16], "inserter", 73.984375, 0],
    [[15], "iron-gear-wheel", 40.3125, 100],
    [[21], "transport-belt", 213.075, 50],
    [[22], "iron-gear-wheel", 35.076249999999995, 100],
] as const;
const three_copy_pairs = [
    [1, 4], [10, "belt"], [11, 10], [12, 9], [13, 16], [14, 15], [15, 16], [16, "belt"], [17, 16], [18, 15], [19, 21],
    [2, 3], [20, 22], [21, "belt"], [21, "belt"], [21, "belt"], [22, 21], [23, 22], [24, 21],
    [3, 4], [4, "belt"], [5, 4], [6, 3], [7, 10], [8, 9], [9, 10],
    ...[1, 2, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 16, 17, 18, 19, 20, 23, 24].map(id => ["belt", id] as const),
] as const;

test("the three-copy hardware check reads format 2 recipes on machines and inserter endpoints", async () => {
    const variant = inserterCraftingClockCases().find(entry => entry.name === "generated-three-copies")!;
    const config = await (await inserterCraftingClockScenario(variant)).config();
    const machines = three_copy_machines.flatMap(([ids, name, crafting_speed, productivity]) =>
        ids.map(id => ({id, recipe: recipeRef(name), crafting_speed, productivity})));
    const endpoint = (id: number | "belt") => typeof id === "number" ? {type: "machine" as const, id} : {type: "belt" as const, id: 1};
    const inserters = three_copy_pairs.map(([source, sink]) => ({source: endpoint(source), sink: endpoint(sink), stack_size: 4}));

    assertOwnClockHardware(hardwareRecording(machines, inserters), config);
});

type Inserter = Recording["inserters"][number];
function hardwareRecording(machines: unknown[], inserters: (Pick<Inserter, "source" | "sink"> & {prototype?: string; stack_size?: number})[]) {
    return parseRecording({
        format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 0,
        config: {machines, inserters: [], belts: []},
        inserters: inserters.map(({prototype, source, sink, stack_size}, index) => ({
            id: index + 1, name: prototype ?? "stack-inserter", source, sink, stack_size: stack_size ?? 4,
            samples: {held_count: [], held_item: [], status: []},
        })),
        machines: [],
    });
}
