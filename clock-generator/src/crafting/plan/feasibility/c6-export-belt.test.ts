import { describe, expect, it } from "vitest";
import { Config } from "../../../config/schema";
import type { InserterEdge } from "../../../data-types/planner-facts";
import { toPlannerFacts } from "../../facts/to-planner-facts";
import { exportedProductsOf } from "../../trial/export-delivery";
import { createEntityRegistryFromConfig } from "../../sequence/config-registry";
import { validateConfig } from "../../plan/validate-config";
import { belt, feasibilityOfConfig, infinityChest, inserter, lane } from "../../../../tests/crafting/feasibility/feasibility-test-helpers";

/**
 * C6, an export belt: machine 1 makes the target, gears, into infinity chest 2; machine 2 makes iron sticks (2 a craft
 * from a plate), and inserter 4 alone fills export belt 3 with them, a hand of 12 every 10 ticks (pickup 1, two
 * rotations of 3, a drop of 12 / 4 = 3 stacks): 12 x 60 / 10 = 72 a second. Inserter 5 puts more sticks into infinity
 * chest 4, so the machine itself is not held back.
 */
const exporting = (consumed: number): Config => ({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 10, copies: 1 },
    machines: [
        { id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, productivity: 0, crafting_speed: 1000 },
        { id: 2, recipe: { name: "iron-stick", quality: 'normal' as const }, productivity: 0, crafting_speed: 1000 },
    ],
    belts: [belt(3, [lane("iron-stick", { consumption_per_second: consumed }), lane("iron-stick")], { strategy: "export" })],
    chests: [infinityChest(1, ["iron-plate"]), infinityChest(2, ["iron-gear-wheel"]), infinityChest(4, ["iron-stick"])],
    inserters: [
        inserter(1, { type: "chest", id: 1 }, { type: "machine", id: 1 }),
        inserter(2, { type: "machine", id: 1 }, { type: "chest", id: 2 }),
        inserter(3, { type: "chest", id: 1 }, { type: "machine", id: 2 }),
        inserter(4, { type: "machine", id: 2 }, { type: "belt", id: 3 }, { stack_size: 12 }),
        inserter(5, { type: "machine", id: 2 }, { type: "chest", id: 4 }),
    ],
} as Config);

/** Each inserter's 72 sticks a second onto a belt of its own, the consumers of each belt taking the given rates */
const twoBelts = (...consumed: [number, number]): Config => {
    const config = exporting(consumed[0]);
    return {
        ...config,
        belts: [...config.belts, belt(4, [lane("iron-stick", { consumption_per_second: consumed[1] }), lane("")], { strategy: "export" })],
        inserters: [...config.inserters, inserter(6, { type: "machine", id: 2 }, { type: "belt", id: 4 }, { stack_size: 12 })],
    } as Config;
};

describe("C6: a product on two belts is judged by its sum", () => {
    it("passes where one belt's rate is above what its inserter carries and the sum is not: 80 and 60 of 72 and 72", () => {
        const { cut, issues } = feasibilityOfConfig(twoBelts(80, 60));
        const exported = cut("C6 belt:3+belt:4#iron-stick");
        expect([exported.need.toString(), exported.capacity!.toString()]).toEqual(["140", "144"]);
        expect(issues).toEqual([]);
    });

    it("is refused where the sum is above what both inserters carry, with both belts named: 145 of 144", () => {
        const { rules, issues, texts } = feasibilityOfConfig(twoBelts(80, 65));
        expect(rules).toEqual(["C6"]);
        expect(issues[0]).toMatchObject({ edges: ["inserter:4/1", "inserter:6/1"], need: 145, capacity: 144, terms: { rule: "C6", belts: [3, 4] } });
        expect(texts[0]).toBe("Inserters 4 and 6 can put at most 144 a second of iron stick onto belts 3 and 4 (2 hands of 12 every 10 ticks), and the consumers outside the build "
            + "take 145 a second off them. Lower the consumption of the belts, or give them more inserters.");
    });
});

/**
 * Inserters 3 and 4 put gears, the target, and sticks into car 2, and inserter 5 alone carries both onto belt 3. The sticks come
 * from a machine of their own, so they have a limit: at speed 1 machine 2 crafts twice a second, 2 sticks a craft, 4 a second.
 */
describe("C6: an item of its own machine that shares an inserter with the target", () => {
    const sharing = (sticks: number): Config => ({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [
            { id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, productivity: 0, crafting_speed: 1 },
            { id: 2, recipe: { name: "iron-stick", quality: 'normal' as const }, productivity: 0, crafting_speed: 1 },
        ],
        belts: [belt(3, [lane("iron-gear-wheel"), lane("iron-stick", { consumption_per_second: sticks })], { strategy: "export" })],
        chests: [infinityChest(1, ["iron-plate"]), { id: 2, type: "car" }],
        inserters: [
            inserter(1, { type: "chest", id: 1 }, { type: "machine", id: 1 }),
            inserter(2, { type: "chest", id: 1 }, { type: "machine", id: 2 }),
            inserter(3, { type: "machine", id: 1 }, { type: "chest", id: 2 }),
            inserter(4, { type: "machine", id: 2 }, { type: "chest", id: 2 }),
            inserter(5, { type: "chest", id: 2 }, { type: "belt", id: 3 }, { filters: [{ name: "iron-gear-wheel", quality: "normal" }, { name: "iron-stick", quality: "normal" }] }),
        ],
    } as Config);

    it("has a limit, what its machine makes: 4 a second passes and 4.01 does not", () => {
        expect(feasibilityOfConfig(sharing(4)).issues).toEqual([]);
        const { rules, texts } = feasibilityOfConfig(sharing(4.01));
        expect(rules).toEqual(["C1"]);
        expect(texts[0]).toContain("Machine 2 (iron stick) crafts at most 2 a second");
    });
});

describe("C6: an export belt gets at most what its fillers put onto it", () => {
    it("1 hand of 12 every 10 ticks puts 72 sticks a second onto belt 3, and its consumers take 72: it passes, exactly at the bound", () => {
        const { cut, issues } = feasibilityOfConfig(exporting(72));
        const exported = cut("C6 belt:3#iron-stick");
        expect([exported.need.toString(), exported.capacity!.toString()]).toEqual(["72", "72"]);
        expect(issues).toEqual([]);
    });

    it("consumers taking 73 sticks a second take more than the 72: refused", () => {
        const { rules, issues, texts } = feasibilityOfConfig(exporting(73));
        expect(rules).toEqual(["C6"]);
        expect(issues[0]).toMatchObject({ edges: ["inserter:4/1"], need: 73, capacity: 72 });
        expect(texts[0]).toMatchInlineSnapshot(`"Inserter 4 can put at most 72 a second of iron stick onto belt 3 (1 hand of 12 every 10 ticks), and the consumers outside the build take 73 a second off it. Lower the belt's consumption, or give it more inserters."`);
    });

    it("with a hand of 16 the planned swing of 12 ticks would put 16 x 60 / 12 = 80 sticks a second and refuse 85; the floor of "
        + "11 ticks puts 87.27 and does not", () => {
        const config = exporting(85);
        config.inserters[3] = { ...config.inserters[3], stack_size: 16 };
        const [filler] = toPlannerFacts(config).edges.filter((edge): edge is InserterEdge => edge.via === "inserter" && edge.entity === "inserter:4");
        expect([filler.hand.by_item, filler.planned.cycle, filler.floor.cycle]).toEqual([16, 12, 11]);
        expect(feasibilityOfConfig(config).issues).toEqual([]);
    });
});

/**
 * The pass has no cut for an item that an output inserter puts onto a belt beside the target: the clock's checks judge it.
 * Machine 1 (jellynut processing, crafting speed 5) makes jelly, the target, and jellynut seed; inserter 2 drops both
 * onto belt 2, whose seed lane's consumers take 10 a second. At 0.02 seed a craft that would be 500 crafts a second of
 * the machine's 5, but the build has a clock at its target, so the pass does not refuse it.
 */
describe("C6: an export an output inserter fills is not refused", () => {
    const byProduct = (): Config => ({
        setpoint: { item: { name: "jelly", quality: "normal" }, items_per_second: 16, copies: 1 },
        machines: [{ id: 1, recipe: { name: "jellynut-processing", quality: 'normal' as const }, productivity: 0, crafting_speed: 5 }],
        belts: [
            belt(1, [lane("jellynut", { lane_end: { kind: "infinite" } }), lane("")]),
            belt(2, [lane("jelly"), lane("jellynut-seed", { consumption_per_second: 10 })], { strategy: "export" }),
        ],
        inserters: [
            inserter(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }),
            inserter(2, { type: "machine", id: 1 }, { type: "belt", id: 2 }, { filters: [{ name: "jelly", quality: "normal" }, { name: "jellynut-seed", quality: "normal" }] }),
        ],
    } as Config);

    it("the clock's checks hold the seed export to its rate, and the pass has no cut for it: it passes", () => {
        const config = byProduct();
        expect(exportedProductsOf(config, createEntityRegistryFromConfig(config)))
            .toMatchObject([{ belt_numbers: [2], item: { name: "jellynut-seed" }, items_per_second: 10 }]);
        const { cuts, issues } = feasibilityOfConfig(config);
        expect(cuts.filter(cut => cut.rule === "C6")).toEqual([]);
        expect(issues).toEqual([]);
        expect(() => validateConfig(config)).not.toThrow();
    });
});
