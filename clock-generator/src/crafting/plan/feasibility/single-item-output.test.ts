import { itemRef } from "../../../data/item-ref";
import { describe, expect, it } from "vitest";
import { config_paths } from "../../../config/config-paths";
import { describeFeasibilityIssue } from "../../../config";
import { loadConfigFromFile } from "../../../config/loader";
import { Config } from "../../../config/schema";
import { generateQuietClockAlternatives } from "../../alternatives/alternatives";
import { assertFeasible } from "./assert-feasible";
import type { InserterEdge } from "../../../data-types/planner-facts";
import { toPlannerFacts } from "../../facts/to-planner-facts";
import { belt, feasibilityOfConfig, infinityChest, inserter, lane, withTarget } from "../../../../tests/crafting/feasibility/feasibility-test-helpers";

const fast = { prototype: "fast-inserter", quality: "legendary", stack_size: 4 } as const;
const bulk = { prototype: "bulk-inserter", quality: "legendary", stack_size: 12 } as const;
const source = { type: "chest", id: 1 } as const;
const belt_sink = { type: "belt", id: 1 } as const;
const drop = { ...belt_sink, drop: { lane: 1, position: 0 } } as const;

const gears: Config = {
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 20, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, productivity: 0, crafting_speed: 1000 }],
    belts: [belt(1, [lane("iron-gear-wheel"), lane("iron-gear-wheel")])],
    chests: [infinityChest(1, ["iron-plate"])],
    inserters: [
        inserter(1, source, { type: "machine", id: 1 }),
        inserter(2, { type: "machine", id: 1 }, belt_sink, fast),
    ],
} as Config;

describe("single-item output feasibility", () => {
    it("admits exact fractional per-copy demand at the timed arm ceiling", () => {
        const config = withTarget(gears, 50, 2.5);
        const result = feasibilityOfConfig(config);
        expect(result.cut("C3 iron-gear-wheel").capacity?.toString()).toBe("20");
        expect(result.issues).toEqual([]);
    });

    it("applies the feasibility margin to the timed arm ceiling", () => {
        expect(() => assertFeasible(withTarget(gears, 20.00000001))).not.toThrow();
        expect(() => assertFeasible(withTarget(gears, 20.00000004))).toThrow(
            /Inserter 2 cannot carry the setpoint\. The build needs 20\.\d+ a second of iron gear wheel and that inserter can place 20 a second\./,
        );
    });

    it("selects a holding fast-inserter clock for Automation 120 below the 20/s per-copy output ceiling", async () => {
        const sample = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        const config: Config = {
            ...sample,
            inserters: sample.inserters.map(entry => entry.source.type === "belt" ? entry : { ...entry, ...fast }),
        };
        const { alternatives, selected_index } = generateQuietClockAlternatives(config);
        expect(alternatives[selected_index].assessment.holds).toBe(true);
        const output = feasibilityOfConfig(config).cut("C3 automation-science-pack");
        expect(output.need.toString()).toBe("40/3");
        expect(output.capacity?.toString()).toBe("20");
    });

    const onOneLane = (fixed: boolean, stack_fed = false): Config => ({
        ...gears,
        inserters: [
            gears.inserters[0],
            ...[2, 3].map(id => inserter(id, { type: "machine", id: 1 }, fixed ? { ...drop, drop: { lane: 1, position: 4 * id } } : belt_sink,
                stack_fed && id === 3 ? { prototype: "stack-inserter", quality: "legendary", stack_size: 16 } : bulk)),
        ],
    });

    it("counts a shared lane once even when both arms feed it", () => {
        const config = onOneLane(true);
        expect(() => assertFeasible(withTarget(config, 30))).not.toThrow();
        expect(() => assertFeasible(withTarget(config, 30.000000015))).not.toThrow();
        expect(() => assertFeasible(withTarget(config, 30.00000006))).toThrow(/Lane 1 of belt 1.*needs 30\.00000006.*can carry 30 a second/);
    });

    it("allows stacked supply to the shared lane", () => {
        expect(() => assertFeasible(withTarget(onOneLane(true, true), 40))).not.toThrow();
    });

    it("allows both sides of a one-listed-lane belt without a fixed drop side", () => {
        expect(() => assertFeasible(withTarget(onOneLane(false), 40))).not.toThrow();
    });

    it("prices each item of shared output at 4.5 ticks per item, using the two-item hand", () => {
        const circuit = "electronic-circuit";
        const plate = "copper-plate";
        const config: Config = {
            ...withTarget(gears, 1),
            chests: [infinityChest(1, ["iron-plate", circuit, plate]), infinityChest(2, [])],
            belts: [belt(1, [lane(circuit, { consumption_per_second: 6 }), lane(plate, { consumption_per_second: 6 })],
                { type: "transport-belt", strategy: "export" })],
            inserters: [
                gears.inserters[0],
                inserter(2, { type: "machine", id: 1 }, { type: "chest", id: 2 }),
                inserter(3, source, belt_sink, { ...fast, filters: [itemRef(circuit), itemRef(plate)] }),
            ],
        };
        const { cut, issues } = feasibilityOfConfig(config);
        expect(cut("C4 inserter:3").need.toString()).toBe("9/10");
        expect(issues).toEqual([]);
    });
});

describe("the limit of an inserter by what it puts down at once on a lane with a stated drop spot", () => {
    const stack = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 } as const;
    // two input inserters bring 240 plates a second, for 120 gears, so that the output inserter alone sets the limit
    const gearsOnto = (sink: Config["inserters"][number]["sink"], output: Partial<Config["inserters"][number]>, stack_size: number): Config => ({
        ...gears,
        belts: [belt(1, [lane("iron-gear-wheel", { stack_size }), lane("", { stack_size })])],
        inserters: [
            gears.inserters[0],
            inserter(3, source, { type: "machine", id: 1 }),
            inserter(2, { type: "machine", id: 1 }, sink, output),
        ],
    });
    const highestRate = (config: Config) => feasibilityOfConfig(config).cut("C3 iron-gear-wheel").capacity?.toString();

    it.each([
        ["fast inserter, stacks of 4, drop spot", drop, fast, 4, "240/11"],
        ["fast inserter, single items, drop spot", drop, fast, 1, "240/11"],
        ["fast inserter, stacks of 4, no drop spot", belt_sink, fast, 4, "20"],
        ["stack inserter, stacks of 4, drop spot", drop, stack, 4, "960/11"],
        ["stack inserter, single items, drop spot", drop, stack, 1, "960/23"],
    ])("%s", (_, sink, output, stack_size, rate) => {
        expect(highestRate(gearsOnto(sink, output, stack_size))).toBe(rate);
    });

    it("accepts 21 a second onto stacks of 4 and refuses 22, above the 240/11 of a hand of 4 every 11 ticks", () => {
        const config = gearsOnto(drop, fast, 4);
        expect(() => assertFeasible(withTarget(config, 21))).not.toThrow();
        expect(() => assertFeasible(withTarget(config, 22))).toThrow("Inserter 2 can take at most 21.82 a second of iron gear wheel out of the build "
            + "(1 hand of 4 every 11 ticks), and the target is 22 a second.");
    });

    it("counts single items for each of the two items a bulk inserter carries onto a lane with stacks", () => {
        const config = gearsOnto(drop, bulk, 4);
        config.chests = [infinityChest(1, ["iron-plate", "iron-gear-wheel"])];
        config.inserters[2] = inserter(2, source, drop, { ...bulk, filters: [itemRef("iron-gear-wheel"), itemRef("iron-plate")] });
        const edges = toPlannerFacts(config).edges.filter((edge): edge is InserterEdge => edge.via === "inserter" && edge.entity === "inserter:2");
        expect(edges.map(edge => [edge.item.name, edge.hand.by_item, edge.floor])).toEqual([
            ["iron-gear-wheel", 12, { pickup: 1, drop: 12, cycle: 19 }],
            ["iron-plate", 12, { pickup: 1, drop: 12, cycle: 19 }],
        ]);
    });
});

describe("single-item output refusal text", () => {
    const carriers = { inserters: [3, 4], per_second: 40, hand: 4, ticks: 12 };

    it.each(["battery", "rocket fuel"])("uses the item name as given for an export of %s", item => {
        const text = describeFeasibilityIssue({
            rule: "C6", nodes: [], edges: [], need: 45, capacity: 40,
            terms: { rule: "C6", belt: 1, item: itemRef(item.replace(/ /g, "-")), carriers, capped: [], per_second: 40, consumed_per_second: 45, timed: true },
        });
        expect(text).toBe(`Inserters 3 and 4 cannot carry the export rate. The build needs 45 a second of ${item} and those inserters can place 40 a second.`);
    });

    it("includes what other routes can carry in the output ceiling", () => {
        const text = describeFeasibilityIssue({
            rule: "C3", nodes: [], edges: [], need: 40, capacity: 35,
            terms: {
                rule: "C3", item: { name: "battery", quality: "normal" }, carriers, capped: [], per_second: 35, target_per_second: 40, copies: 1,
                output_lanes: [{ belt: 1, lane: 1, stack: 1 }], output_elsewhere: 5,
            },
        });
        expect(text).toBe("Lane 1 of belt 1 cannot carry the setpoint. The build needs 40 a second of battery and the output can carry 35 a second, of which 5 a second comes from other routes.");
    });
});
