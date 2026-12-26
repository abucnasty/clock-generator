import { describe, expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import type { Config } from "../../config/schema";
import { quiet } from "../generate-blueprint-test-helpers";
import { validateConfig } from "../plan/validate-config";
import { generateClockAlternatives } from "./alternatives";

const ref = (name: string) => ({ name, quality: "normal" });
const arm = (id: number, source: object, sink: object) => ({ id, source, sink, prototype: "stack-inserter", quality: "legendary", stack_size: 16 });

/** One stack inserter brings an electronic circuit machine cable and plates from one infinity chest that keeps `plates` iron plates */
const circuits = (plates: number): Promise<Config> => parseConfig(JSON.stringify({
    format: 2,
    setpoint: { item: ref("electronic-circuit"), items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: ref("electronic-circuit"), prototype: "assembling-machine-3", crafting_speed: 10, productivity: 0 }],
    belts: [],
    chests: [
        { id: 1, type: "infinity-chest", item_filter: [{ item_name: ref("copper-cable"), request_count: 100 }, { item_name: ref("iron-plate"), request_count: plates }] },
        { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
    ],
    inserters: [arm(1, { type: "chest", id: 1 }, { type: "machine", id: 1 }), arm(2, { type: "machine", id: 1 }, { type: "chest", id: 2 })],
}));

describe("a stack inserter that takes two items from one infinity chest", () => {
    it("is checked, and told that no clock holds, where the chest gives one plate at a time", async () => {
        const config = await circuits(1);
        expect(validateConfig(config).transfer_plan.entities.map(it => it.entity_id).sort()).toEqual(["inserter:1", "inserter:2"]);
        // The windows are as long as the hands of the planning run. A hand of 16 single plates takes longer than one of
        // cable, so it does not fit where the clock's cable and plates come in another order.
        const { alternatives, why_not_stable } = generateClockAlternatives(config, { logger: quiet });
        expect(alternatives.length).toBeGreaterThan(0);
        expect(alternatives.filter(it => it.verdict === "stable" || Number(it.assessment.items_per_second) >= 1)).toEqual([]);
        expect(why_not_stable?.message).toMatch(/^No clock holds the setpoint of 1 a second\./);
    });

    it("keeps its clock where the chest gives a full hand of plates at once", async () => {
        const { alternatives, selected_index } = generateClockAlternatives(await circuits(100), { logger: quiet });
        const { id, verdict, assessment, result } = alternatives[selected_index]!;
        expect({ id, verdict, rate: assessment.items_per_second, ticks: result.simulation_duration.ticks, windows: result.clock_windows }).toEqual({
            id: "takt_batches_observed", verdict: "stable", rate: 1, ticks: 1920,
            windows: {
                "inserter:1": [{ start: 20, end: 57 }, { start: 60, end: 65 }, { start: 68, end: 73 }, { start: 76, end: 81 }],
                "inserter:2": [{ start: 1, end: 16 }],
            },
        });
    });
});
