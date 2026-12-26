import { describe, expect, it } from "vitest";
import { askPartsOfConfig } from "../../tests/core/core-part";
import { generateQuietClockAlternatives } from "../crafting/alternatives/alternatives";
import { configForSimulator } from "../crafting/plan/core-config";
import { validateConfig } from "../crafting/plan/validate-config";
import { itemRef } from "../data/item-ref";
import { insertersScopeProblem } from "./inserter-scope";
import { ConfigSchema, type Config } from "./schema";

type End = "dead_end" | "infinite" | "unknown" | "consumption" | null;
/** A lane by its item (null for none) and its end (null for none stated) */
type Lane = [item: string | null, end: End];
const legendary = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };

/** Gears from the plates on a belt, or, with `silo`, the plates into a rocket silo */
function build(lanes: [Lane, Lane], source: object, { inserter = legendary, stack = 4, belt = "turbo-transport-belt", silo = false } = {}): Config {
    return ConfigSchema.parse({
        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
        machines: silo ? [] : [{ id: 1, recipe: itemRef("iron-gear-wheel"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        belts: [{ id: 1, type: belt, ...(lanes.some(([, end]) => end === "consumption") && { strategy: "export" }), lanes: lanes.map(([item, end]) => ({
            ingredient: item && itemRef(item), stack_size: stack, ...(end === "consumption" ? { consumption_per_second: 1 } : end && { lane_end: { kind: end } }) })) }],
        chests: [silo ? { id: 2, type: "rocket-silo" } : { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
        inserters: [{ id: 1, source: { type: "belt", id: 1, near_lane: 1, ...source }, sink: silo ? { type: "chest", id: 2 } : { type: "machine", id: 1 }, ...inserter },
            ...(silo ? [] : [{ id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, ...legendary }])],
    });
}

/** Whether the page's check, the core with the ends filled in, and the core with the configuration as it is take the build */
function decisions(config: Config): boolean[] {
    const runs = (made: Config) => {
        try { askPartsOfConfig(made, []); return true; } catch (error) {
            if (/dead end|lane ends|not supported/.test(String(error))) return false;
            throw error;
        }
    };
    return [insertersScopeProblem(config) === null, runs(configForSimulator(config)), runs(config)];
}
const accepted = [true, true, true], refused = [false, false, false];

const bend = { pickup_layout: "bend-left-terminal", pickup_lane_lines: [1, 2] };
const front = { pickup_layout: "front-straight-end", front_end_supply: "kept_fed" };
const plate = "iron-plate", copper = "copper-plate";

describe("a lane that states no end is judged as a dead end", () => {
    it("at a terminal bend, with the same clocks as with a stated dead end", () => {
        const clocksOf = (end: End) => {
            const config = build([[plate, end], [null, null]], bend);
            expect(() => validateConfig(config)).not.toThrow();
            return generateQuietClockAlternatives(config).alternatives.map(({ label, verdict, result }) => ({ label, verdict, blueprint: result.blueprint }));
        };
        const stated = clocksOf("dead_end");
        expect(stated.length).toBeGreaterThan(0);
        expect(clocksOf(null)).toEqual(stated);
    });

    it.each<[string, [Lane, Lane], object, Parameters<typeof build>[2], boolean[]]>([
        ["a bend, one lane stated", [[plate, null], [plate, "dead_end"]], bend, {}, accepted],
        ["a bend, beside an infinite end", [[plate, null], [plate, "infinite"]], bend, {}, refused],
        ["a bend, a lane with a consumption", [[plate, "consumption"], [null, null]], bend, {}, refused],
        ["a front pickup", [[plate, null], [null, null]], front, {}, accepted],
        ["a front pickup, the empty lane beside a stated dead end", [[plate, "dead_end"], [null, null]], front, {}, accepted],
        ["a front pickup, the empty lane beside an infinite end", [[plate, "infinite"], [null, null]], front, {}, refused],
        ["a front pickup, beside a lane that no inserter takes from", [[plate, null], [copper, null]], front, {}, accepted],
        ["a front pickup, beside a lane with an infinite end", [[plate, null], [copper, "infinite"]], front, {}, refused],
        ["a front pickup, beside a lane with a consumption", [[plate, null], [copper, "consumption"]], front, {}, refused],
        ["a rocket silo", [[plate, null], [null, null]], {}, { silo: true }, accepted],
        ["a rocket silo, an infinite end", [[plate, "infinite"], [null, null]], {}, { silo: true }, refused],
    ])("%s", (_name, lanes, source, fields, expected) => {
        expect(decisions(build(lanes, source, fields))).toEqual(expected);
    });

    it("says that both lanes must have a dead end", () => {
        expect(insertersScopeProblem(build([[plate, "infinite"], [null, null]], front))).toBe("Inserter 1, Belt 1. Both lanes must have a dead end.");
    });

    // every recorded pickup is admitted now (BELT_PICKUP_NOT_ADMITTED is empty), so a plate lane of any end is taken from a moving belt too
    it.each<[End, boolean[]]>([["dead_end", accepted], [null, accepted], ["infinite", accepted], ["unknown", accepted]])("a pickup of a plate lane with end %s, beside a lane that states no end", (end, expected) => {
        const inserter = { prototype: "inserter", quality: "normal", stack_size: 1 };
        expect(decisions(build([[copper, null], [plate, end]], { pickup_layout: "side-entrance" }, { inserter, stack: 1, belt: "express-transport-belt" }))).toEqual(expected);
    });

    it.each<[string, string, boolean[]]>([["both lanes", plate, refused], ["one lane", copper, accepted]])("beside an infinite end, an inserter that takes from %s", (_name, second, expected) => {
        const inserter = { prototype: "bulk-inserter", quality: "legendary", stack_size: 12 };
        for (const lanes of [[[plate, null], [second, "infinite"]], [[plate, "infinite"], [second, null]]] as [Lane, Lane][]) {
            expect(decisions(build(lanes, {}, { inserter }))).toEqual(expected);
        }
    });
});
