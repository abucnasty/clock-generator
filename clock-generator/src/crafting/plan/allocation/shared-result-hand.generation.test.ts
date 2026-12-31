import { describe, expect, it } from "vitest";
import { infinityChest, inserter } from "../../../../tests/crafting/feasibility/feasibility-test-helpers";
import { ConfigSchema, type Config } from "../../../config/schema";
import { itemRef } from "../../../data/item-ref";
import { generateQuietClockAlternatives } from "../../alternatives/alternatives";
import { planClockAlternatives } from "../../alternatives/alternatives-plan";
import { generateClockForConfig } from "../../generate/generate-clock";
import { leaveOutBackwardScheduling } from "../../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

/**
 * A recycler destroys circuits and places copper cable and iron plate into a car, and one inserter that does not wait
 * for a full hand takes both out: every way to a clock gives one that holds, with both results taken out.
 */
const logger = { log() { }, warn() { }, error() { }, debug() { } };
const CIRCUIT = "electronic-circuit";
const RESULTS = ["copper-cable", "iron-plate"].map(name => itemRef(name));
const chest = (id: number) => ({ type: "chest", id }) as const;
const machine = (id: number) => ({ type: "machine", id }) as const;

function build(prototype: "bulk-inserter" | "fast-inserter" | "long-handed-inserter" | "inserter", items_per_second: number, productivities = [0]): Config {
    return ConfigSchema.parse({
        setpoint: { item: itemRef(CIRCUIT), items_per_second, copies: 1, counts: "destroyed" },
        machines: productivities.map((productivity, index) => ({
            id: index + 1, recipe: { name: `${CIRCUIT}-recycling`, quality: "normal" }, productivity, crafting_speed: 0.5, prototype: "recycler", result_target: chest(14),
        })),
        belts: [],
        chests: [infinityChest(11, [CIRCUIT]), { id: 14, type: "car" }, { ...infinityChest(15, []), remove_unfiltered_items: true }],
        inserters: [...productivities.map((_, index) => inserter(index + 2, chest(11), machine(index + 1))),
            inserter(7, chest(14), chest(15), { prototype, filters: RESULTS })],
    });
}

describe.each<[string, () => Config]>([
    ["a bulk inserter", () => build("bulk-inserter", 0.5)],
    ["a bulk inserter near the most the recycler destroys", () => build("bulk-inserter", 15)],
    ["a bulk inserter behind two recyclers of unlike productivity", () => build("bulk-inserter", 4, [0, 50])],
    ["a fast inserter", () => build("fast-inserter", 0.5)],
    ["a long-handed inserter", () => build("long-handed-inserter", 0.5)],
    ["a basic inserter", () => build("inserter", 0.5)],
])("%s that takes both results out of the car", (_, configOf) => {
    it("gets one clock that holds, with windows of its own", () => {
        const result = generateClockForConfig(configOf(), { logger, verify_as_built: true });
        expect(result.stability_check.holds).toBe(true);
        expect(result.stability_check.as_built?.holds).toBe(true);
        expect(result.stability_check.actual_output_items).toBe(result.stability_check.expected_output_items);
        expect(result.clock_windows["inserter:7"].length).toBeGreaterThan(0);
        expect(result.random_margins!.windows.every(it => it.room_items >= it.needed_items)).toBe(true);
    });

    it("gets a stable clock from the generation of the page and of the command line", () => {
        expect(planClockAlternatives(configOf(), { logger }).primary?.alternatives[0].verdict).toBe("stable");
        const alternatives = generateQuietClockAlternatives(configOf()).alternatives;
        expect(alternatives.length).toBeGreaterThan(0);
        // stable: it holds, and it is back at its output after every loss that is tried
        expect(alternatives.map(it => it.verdict)).toEqual(alternatives.map(() => "stable"));
    });
});
