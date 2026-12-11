import { describe, expect, it } from "vitest";
import { Config } from "../../config/schema";
import { assertFeasible } from "./assert-feasible";
import { belt, feasibilityOfConfig, infinityChest, inserter, lane, withTarget } from "./feasibility-test-helpers";

const fast = { prototype: "fast-inserter", quality: "legendary", stack_size: 4 } as const;
const bulk = { prototype: "bulk-inserter", quality: "legendary", stack_size: 12 } as const;
const source = { type: "chest", id: 1 } as const;
const beltSink = { type: "belt", id: 1 } as const;
const drop = { ...beltSink, drop: { lane: 1, position: 0 } } as const;

const gears: Config = {
    setpoint: { item: "iron-gear-wheel", items_per_second: 20, copies: 1 },
    machines: [{ id: 1, recipe: "iron-gear-wheel", productivity: 0, crafting_speed: 1000 }],
    belts: [belt(1, [lane("iron-gear-wheel")])],
    chests: [infinityChest(1, ["iron-plate"])],
    inserters: [
        inserter(1, source, { type: "machine", id: 1 }),
        inserter(2, { type: "machine", id: 1 }, beltSink, fast),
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
        expect(() => assertFeasible(withTarget(gears, 20.00000004))).toThrow(/Inserter 2.*can place 20/s);
    });

    const onOneLane = (fixed: boolean, stackFed = false): Config => ({
        ...gears,
        inserters: [
            gears.inserters[0],
            ...[2, 3].map(id => inserter(id, { type: "machine", id: 1 }, fixed ? { ...drop, drop: { lane: 1, position: 4 * id } } : beltSink,
                stackFed && id === 3 ? { prototype: "stack-inserter", quality: "legendary", stack_size: 16 } : bulk)),
        ],
    });

    it("counts a shared lane once even when both arms feed it", () => {
        const config = onOneLane(true);
        expect(() => assertFeasible(withTarget(config, 30))).not.toThrow();
        expect(() => assertFeasible(withTarget(config, 30.000000015))).not.toThrow();
        expect(() => assertFeasible(withTarget(config, 30.00000006))).toThrow(/Lane 1 of belt 1.*needs 30\.00000006.*can carry 30/s);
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
                inserter(3, source, beltSink, { ...fast, filters: [circuit, plate] }),
            ],
        };
        const { cut, issues } = feasibilityOfConfig(config);
        expect(cut("C4 inserter:3").need.toString()).toBe("9/10");
        expect(issues).toEqual([]);
    });
});
