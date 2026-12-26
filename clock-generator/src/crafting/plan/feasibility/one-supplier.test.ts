import { describe, expect, it } from "vitest";
import { Config, ConfigSchema } from "../../../config/schema";
import { FeasibilityError } from "../../../config";
import { belt, feasibilityOfConfig, infinityChest, inserter, lane, withTarget } from "../../../../tests/crafting/feasibility/feasibility-test-helpers";
import { itemRef } from "../../../data/item-ref";
import { generateClockForConfig } from "../../generate/generate-clock";
import { targetRateMaxOf } from "../max-rate";
import { validateConfig } from "../validate-config";

/**
 * A supplier that alone feeds some of a recipe's machines. Gear assemblers 1 and 2 make at most 20 gears a second each
 * (2 plates a gear) into chest 1, furnace 3 makes 0.3125 plates a second, and lane 1 of belt 1 brings 120.
 */
const maker = (id: number, name: string, prototype: string, crafting_speed: number): Config["machines"][number] =>
    ({ id, recipe: itemRef(name), prototype, crafting_speed, productivity: 0 });
const gears = (id: number) => maker(id, "iron-gear-wheel", "assembling-machine-3", 10);
const furnace = (id: number, crafting_speed = 1) => maker(id, "iron-plate", "electric-furnace", crafting_speed);

/** An end of an inserter, "machine 2" */
const at = (end: string) => ({ type: end.split(" ")[0], id: Number(end.split(" ")[1]) }) as { type: "machine"; id: number };

/** A build of 30 gears a second; belt 1 brings plates, belt 2 ore, and chest 4 gives plates without end */
const build = (machines: Config["machines"], ways: readonly (readonly [string, string])[]): Config => ConfigSchema.parse({
    setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 30, copies: 1 },
    machines,
    belts: [belt(1, [lane("iron-plate"), lane("")]), belt(2, [lane("iron-ore"), lane("")])],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, { id: 2, type: "buffer-chest", storage_size: 48, item_filter: itemRef("iron-plate") }, infinityChest(4, ["iron-plate"])],
    inserters: ways.map(([source, sink], index) => inserter(index + 1, at(source), at(sink))),
});

const OUT = [["machine 1", "chest 1"], ["machine 2", "chest 1"]] as const;
const FURNACE_TO_1 = [["belt 1", "machine 2"], ["belt 2", "machine 3"], ["machine 3", "machine 1"], ...OUT] as const;
const FURNACE_TO_2 = [["belt 1", "machine 1"], ["belt 2", "machine 3"], ["machine 3", "machine 2"], ...OUT] as const;

const TOO_SLOW = "Machine 3 (iron plate) crafts at most 0.31 a second. The target needs 20 crafts a second of it (20 a second of iron plate at 1 a craft). Lower the target, or add machines or make them faster.";
const textsAt = (config: Config, items_per_second: number) => feasibilityOfConfig(withTarget(config, items_per_second)).texts;

describe("a furnace that alone feeds one of two gear assemblers", () => {
    const orders = [
        ["first", [furnace(3), gears(1), gears(2)]],
        ["in the middle", [gears(1), furnace(3), gears(2)]],
        ["last", [gears(1), gears(2), furnace(3)]],
    ] as const;
    const cases = orders.flatMap(([place, machines]) => [
        [`machine 1, the furnace ${place} in the list`, build([...machines], FURNACE_TO_1)],
        [`machine 2, the furnace ${place} in the list`, build([...machines], FURNACE_TO_2)],
    ] as const);

    it.each(cases)("%s: 30 gears a second need 10 of its assembler and so 20 plates of the furnace: refused", (_name, config) => {
        expect(textsAt(config, 30)).toEqual([TOO_SLOW]);
    });

    it.each(cases)("%s: 20 + 0.3125 / 2 = 20.15625 is the most, accepted, and just over it is refused", (_name, config) => {
        expect(textsAt(config, 20.15625)).toEqual([]);
        expect(textsAt(config, 20.1563)).toHaveLength(1);
        for (const target of [0.5, 20.15625, 30, 1000]) {
            const max = targetRateMaxOf(withTarget(config, target))!;
            expect(max.per_copy).toEqual({ numerator: 645, denominator: 32 });
            expect(max.cut).toBe("C1 machine:iron-plate");
        }
        expect(targetRateMaxOf(config)!.limit).toBe(TOO_SLOW);
    });

    it.each([
        ["the assembler is hardly faster than its furnace allows", { ...gears(1), crafting_speed: 0.08 }, furnace(3), { numerator: 645, denominator: 32 }],
        ["the furnace is hardly slower than its assembler", gears(1), furnace(3, 127.95), { numerator: 5119, denominator: 128 }],
    ] as const)("the most does not depend on the target it is asked at, where %s", (_name, assembler, supplier, per_copy) => {
        const config = build([assembler, gears(2), supplier], FURNACE_TO_1);
        const most = per_copy.numerator / per_copy.denominator;
        for (const target of [0.5, 19, most, most + 0.003, most + 0.01, 30, 40, 41, 1000]) {
            expect(targetRateMaxOf(withTarget(config, target))?.per_copy, `asked at ${target}`).toEqual(per_copy);
        }
        expect(textsAt(config, most)).toEqual([]);
        expect(textsAt(config, most + 0.003)).toHaveLength(1);
    });

    it.each([["Check", validateConfig], ["Generate", generateClockForConfig]] as const)("%s refuses it", (_name, run) => {
        const config = cases[0][1];
        expect(() => run(config)).toThrow(FeasibilityError);
        expect(() => run(config)).toThrow(TOO_SLOW);
    });

    it("refuses nothing where the belt reaches its assembler too", () => {
        const config = build([furnace(3), gears(1), gears(2)], [...FURNACE_TO_1, ["belt 1", "machine 1"]]);
        expect(textsAt(config, 30)).toEqual([]);
        expect(targetRateMaxOf(config)!.per_copy_per_second).toBe(40);
    });

    it("refuses nothing where a chest that gives plates feeds its assembler too, but does where the chest feeds only the other", () => {
        expect(textsAt(build([furnace(3), gears(1), gears(2)], [...FURNACE_TO_1, ["chest 4", "machine 1"]]), 30)).toEqual([]);
        expect(textsAt(build([furnace(3), gears(1), gears(2)], [...FURNACE_TO_1, ["chest 4", "machine 2"]]), 30)).toEqual([TOO_SLOW]);
    });

    it("refuses it where the furnace's plates pass through a chest", () => {
        const config = build([furnace(3), gears(1), gears(2)],
            [["belt 1", "machine 2"], ["belt 2", "machine 3"], ["machine 3", "chest 2"], ["chest 2", "machine 1"], ...OUT]);
        expect(textsAt(config, 30)).toEqual([TOO_SLOW]);
    });
});

describe("two furnaces", () => {
    const each = (speed_3: number, speed_4: number) => build([furnace(3, speed_3), furnace(4, speed_4), gears(1), gears(2)],
        [["belt 2", "machine 3"], ["belt 2", "machine 4"], ["machine 3", "machine 1"], ["machine 4", "machine 2"], ...OUT]);

    it("each feeding one assembler: the slow one is refused though the fast one could make every plate", () => {
        expect(textsAt(each(1, 1000), 30)).toEqual([TOO_SLOW]);
        expect(targetRateMaxOf(each(1, 1000))!.per_copy_per_second).toBe(20.15625);
        expect(textsAt(each(1000, 1), 30)).toEqual([TOO_SLOW.replace("Machine 3", "Machine 4")]);
    });

    it("each feeding one assembler, both fast enough: accepted; both slow: refused together", () => {
        expect(textsAt(each(1000, 1000), 30)).toEqual([]);
        const { issues } = feasibilityOfConfig(each(1, 1));
        expect(issues).toMatchObject([{ rule: "C1", nodes: ["machine:3", "machine:4"], need: 60, capacity: 0.625 }]);
    });
});

it("one furnace that feeds both assemblers must make all 60 plates", () => {
    const { issues } = feasibilityOfConfig(build([furnace(3), gears(1), gears(2)],
        [["belt 2", "machine 3"], ["machine 3", "machine 1"], ["machine 3", "machine 2"], ...OUT]));
    expect(issues).toMatchObject([{ rule: "C1", nodes: ["machine:3"], need: 60, capacity: 0.3125 }]);
});

it("a loop: a recycler that eats gears and alone feeds assembler 1 their plates is asked for what assembler 2 cannot make", () => {
    const recycler = { ...maker(3, "iron-gear-wheel-recycling", "recycler", 0.5), result_target: { type: "chest", id: 2 } } as Config["machines"][number];
    const ways = [["belt 1", "machine 2"], ["machine 2", "machine 3"], ["chest 2", "machine 1"], ...OUT] as const;
    for (const machines of [[recycler, gears(1), gears(2)], [gears(2), gears(1), recycler]]) {
        expect(textsAt(build(machines, ways), 20)).toEqual([]);
        // 10 gears of assembler 1 take 20 plates a second, at half a plate for each gear recycled
        expect(feasibilityOfConfig(build(machines, ways)).cut("C1 machine:iron-gear-wheel-recycling").need.toDecimal()).toBe(40);
        expect(feasibilityOfConfig(build(machines, ways)).issues).toMatchObject([{ rule: "C1", nodes: ["machine:3"] }]);
        expect(targetRateMaxOf(build(machines, ways))).not.toBeNull();
    }
});
