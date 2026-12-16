import {afterEach, expect, test, vi} from "vitest";
import {HarnessOptions, HarnessSession} from "../../../src/harness/factorio-harness";
import {parseRecording} from "../../../src/verification/recording";
import {
    assertOneCopyHardware,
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
        const recording = parseRecording({
            format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 0,
            config: {machines, inserters: [], belts: []},
            inserters: config.inserters.map(({id, prototype, source, sink, stack_size}) => ({
                id, name: prototype ?? "stack-inserter", source, sink, stack_size,
                samples: {held_count: [], held_item: [], status: []},
            })),
            machines: [],
        });

        assertOneCopyHardware(recording, config);
    },
);
