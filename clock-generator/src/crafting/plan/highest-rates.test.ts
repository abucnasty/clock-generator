import { beforeEach, describe, expect, it } from "vitest";
import { gearsAndSticksOfTwoMachines, reversed, twoProductBuild, type Setpoint, type TwoProductBuild } from "../../../tests/configs/gears-and-sticks";
import { arm, at, item, sticksAndRails, withSecondStickBelt } from "../../../tests/configs/sticks-and-rails";
import { config_paths } from "../../config/config-paths";
import { assertLaneCapacity } from "../../config/lane-capacity-validator";
import { registerOutputLinesPreflight } from "../../config/output-lines-plan";
import { ConfigSchema, type Config } from "../../config/schema";
import type { SetpointRate } from "../../config/setpoint-rate";
import { itemRef } from "../../data/item-ref";
import { fraction } from "../../data-types/fraction";
import { ratioOf } from "../../entities/traits/ratio";
import { assertFeasible } from "./feasibility/assert-feasible";
import { highestEqualRateOf, highestRateOf, targetRateMaxOf } from "./max-rate";
import { decimalAtMost } from "./rate-limits";

/** What the real refusals say of a build, null where they accept it */
function refusalOf(raw: object): string | null {
    const config = ConfigSchema.parse(raw) as Config;
    try {
        assertFeasible(config);
        assertLaneCapacity(config);
        return null;
    } catch (error) {
        return (error as Error).message;
    }
}

interface ListBuild { setpoints: Setpoint[]; copies: number; machines: { id: number; crafting_speed: number }[]; belts: object[]; inserters: object[] }
type Rates = readonly [SetpointRate, SetpointRate];

const withRates = <T extends ListBuild>(raw: T, rates: Rates): T => ({ ...raw, setpoints: raw.setpoints.map((entry, index) => ({ ...entry, items_per_second: rates[index] })) });
const atSpeed = <T extends ListBuild>(raw: T, crafting_speed: number, ...ids: number[]): T =>
    ({ ...raw, machines: raw.machines.map(it => ids.length === 0 || ids.includes(it.id) ? { ...it, crafting_speed } : it) });

const DIRECT = twoProductBuild(config_paths.IRON_GEAR_WHEEL_AND_IRON_STICK_DIRECT);
const SIDELOADED = twoProductBuild(config_paths.INSERTER_AND_TRANSPORT_BELT_SIDELOADED);
const turbo = (id: number, ...lanes: object[]) => ({ id, type: "turbo-transport-belt", flow_direction: 4, lanes });
const lane = (name: string | null, more: object = {}) => ({ ingredient: name === null ? null : item(name), stack_size: 4, ...more });

/** The direct build with fast machines. Inserters 2 (gears) and 4 (sticks) both drop onto lane 1, whose stacks of 2 carry 60 x 2 / 2 = 60 a second. */
const ONTO_ONE_LANE = {
    ...atSpeed(DIRECT, 50),
    belts: [turbo(1, lane("iron-gear-wheel", { stack_size: 2 }), lane("iron-stick", { stack_size: 2 }))],
    inserters: DIRECT.inserters.map(it => it.sink.type === "belt" ? { ...it, sink: { ...it.sink, drop: { lane: 1, position: 0.5 } } } : it),
} as TwoProductBuild;

/** The same belt with output lines: both inserters of each copy drop onto the one line that ends as lane 1 */
const ontoOneLine = (copies: number) => ({
    ...atSpeed(DIRECT, 50), copies,
    belts: [turbo(1, lane("iron-gear-wheel", { stack_size: 2 }), lane("iron-stick", { stack_size: 2 }))],
    output_lines: {
        lines: [{ id: "left", length: 2560, end: "loader" }, { id: "right", length: 2560, end: "loader" }], side_loads: [], splitters: [],
        drops: Array.from({ length: copies }, (_, index) => [2, 4].map((inserter, place) => ({ inserter, copy: index + 1, entity: null, line: "left", spot: 512 * (2 * index + place) + 256 }))).flat(),
        terminal_lanes: [{ line: "left", belt: 1, lane: 1, physical: 1 }, { line: "right", belt: 1, lane: 2, physical: 2 }], copies, fallbacks: [],
    },
}) as TwoProductBuild;

/** The sticks of one fast machine on two belts: 120 a second on the lane of belt 1, and 15 / 2 on that of belt 2, which is slow and has no stacks */
const UNEQUAL_BELTS = {
    ...atSpeed(DIRECT, 50, 2),
    belts: [...DIRECT.belts, { id: 2, type: "transport-belt", flow_direction: 4, lanes: [lane(null, { stack_size: 1 }), lane("iron-stick", { stack_size: 1 })] }],
    inserters: [...DIRECT.inserters, { ...DIRECT.inserters.find(it => it.id === 4)!, id: 5, sink: at("belt", 2) }],
} as TwoProductBuild;

const RAILS = reversed(sticksAndRails(2, 2));
const FAST_RAILS = atSpeed(RAILS, 50);
/** A second inserter of sticks beside the first, so that the lane is full before the hands are */
const FAST_RAILS_TWO_ARMS = { ...FAST_RAILS, inserters: [...FAST_RAILS.inserters, arm(6, at("machine", 1), at("belt", 1), "iron-stick")] };

/**
 * The side-loaded build with a machine of 5 gears a second and fast ones behind it, and a second supply of gears for the
 * inserters: a lane of belt 2, which is slow and has no stacks, 15 / 2 a second
 */
const SECOND_SUPPLY = {
    ...atSpeed(atSpeed(SIDELOADED, 2.5, 1), 10, 2, 3),
    belts: [...SIDELOADED.belts, { id: 2, type: "transport-belt", flow_direction: 4, lanes: [lane("iron-gear-wheel", { stack_size: 1 }), lane(null, { stack_size: 1 })] }],
    inserters: [...SIDELOADED.inserters, arm(8, at("belt", 2), at("machine", 2), "iron-gear-wheel")],
} as TwoProductBuild;

/** Transport belts and gears from one supply of 60 plates a second that the copies share; each copy has an output belt of its own */
const sharedSupply = (copies: number) => ({
    format: 2, copies, setpoints: [{ item: item("transport-belt"), items_per_second: 4 }, { item: item("iron-gear-wheel"), items_per_second: 6 }],
    machines: [[1, "iron-gear-wheel"], [2, "transport-belt"]].map(([id, name]) => ({ id: id as number, recipe: item(name as string), prototype: "assembling-machine-3", crafting_speed: 30, productivity: 0 })),
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-plate", { supply_rate: 60, sharing: "shared", lane_end: { kind: "dead_end" } }), lane(null)] },
        { id: 2, type: "turbo-transport-belt", lanes: [lane("transport-belt", { sharing: "per_copy" }), lane("iron-gear-wheel", { sharing: "per_copy" })] }],
    chests: [],
    inserters: [arm(1, at("belt", 1), at("machine", 1)), arm(2, at("belt", 1), at("machine", 2)), arm(3, at("machine", 1), at("machine", 2)),
        arm(4, at("machine", 1), at("belt", 2)), arm(5, at("machine", 2), at("belt", 2))],
});

/** For all copies: the highest rate of each product beside the stated one of the other, and the highest equal rate. Each with what the refusal above it names. */
interface Case { name: string; raw: ListBuild; rates: Rates; first: Most; second: Most; equal: Most }
type Most = readonly [rate: number | readonly [number, number], named: string];

const GEARS = "Machine 1 (iron gear wheel)", ONE_LANE = "Lane 1 of belt 1", STICKS = "Machine 1 (iron stick)";

/**
 * Crafts take half a second: 2.5 a second at speed 1.25 and 100 at speed 50. A craft of sticks gives 2 and one of rails gives 2
 * for 1 stick, one of gears takes 2 plates, one of transport belts gives 2 for a gear and a plate. A legendary stack inserter
 * takes 8 ticks for a swing and 1 more for each stack after the first: 11 ticks for 16 items in stacks of 4, 960/11 a second.
 * A lane of a turbo belt carries 30 stacks a second, 120 items in stacks of 4.
 */
const CASES: Case[] = [
    // 2.5 gears and 5 sticks
    { name: "one belt with a lane each", raw: DIRECT, rates: [2, 4], first: [2.5, GEARS], second: [5, "Machine 2 (iron stick)"], equal: [2.5, GEARS] },
    { name: "one belt with a lane each, two copies", raw: { ...DIRECT, copies: 2 }, rates: [2, 4], first: [5, GEARS], second: [10, "Machine 2 (iron stick)"], equal: [5, GEARS] },
    // two machines of 5 sticks
    { name: "a product on both lanes of a belt", raw: gearsAndSticksOfTwoMachines("both lanes of a belt", 1, 2, 4), rates: [2, 4],
        first: [2.5, GEARS], second: [10, "Machines 2 and 3 (iron stick)"], equal: [2.5, GEARS] },
    // 5 sticks less half of the rails: 5 - s / 2 = s is 10/3, and 5 - 2 / 2 is 4. Rails are made at 5 a second, which take 2.5 sticks.
    { name: "a product on two belts from one machine", raw: withSecondStickBelt() as ListBuild, rates: [2, 2], first: [5, "Machine 2 (rail)"], second: [4, STICKS], equal: [[10, 3], STICKS] },
    { name: "a product on two belts, each filled by two machines", raw: gearsAndSticksOfTwoMachines("two belts, each filled by both machines", 1, 2, 4), rates: [2, 4],
        first: [2.5, GEARS], second: [10, "Machines 2 and 3 (iron stick)"], equal: [2.5, GEARS] },
    // 5 and 10 sticks
    { name: "a product on two belts from machines of unequal speed", raw: gearsAndSticksOfTwoMachines("a belt for each machine", 2, 2, 4), rates: [2, 4],
        first: [2.5, GEARS], second: [15, "Machines 2 and 3 (iron stick)"], equal: [2.5, GEARS] },
    // the planner gives each belt half of the sticks, and belt 2 carries 7.5
    { name: "two belts of which the smaller one is full at its even share", raw: UNEQUAL_BELTS, rates: [2, 4], first: [2.5, GEARS], second: [15, "Lane 2 of belt 2"], equal: [2.5, GEARS] },
    // the lane's 60 less 20 sticks, less 10 gears, and by half
    { name: "both products on one lane", raw: ONTO_ONE_LANE, rates: [10, 20], first: [40, ONE_LANE], second: [50, ONE_LANE], equal: [30, ONE_LANE] },
    { name: "a product that the build takes back, the machine as the limit", raw: RAILS, rates: [2, 2], first: [5, "Machine 2 (rail)"], second: [4, STICKS], equal: [[10, 3], STICKS] },
    // the hand carries the sticks and half as many as the rails: 960/11 - 1, and 960/11 x 2/3. Rails have a hand of their own, 960/11.
    { name: "a product that the build takes back, the inserter as the limit", raw: FAST_RAILS, rates: [2, 2], first: [[960, 11], "Inserter 5"], second: [[949, 11], "Inserter 2"], equal: [[640, 11], "Inserter 2"] },
    // the lane carries them: 120 - 1, and 120 x 2/3
    { name: "a product that the build takes back, the lane as the limit", raw: FAST_RAILS_TWO_ARMS, rates: [2, 2], first: [[960, 11], "Inserter 5"], second: [119, ONE_LANE], equal: [80, ONE_LANE] },
    // 2.5 gears: one an inserter, half of one a transport belt. 2.5 - 2 / 2, (2.5 - 1) x 2, and 2.5 / 1.5
    { name: "a machine that both products share", raw: SIDELOADED, rates: [1, 2], first: [1.5, GEARS], second: [3, GEARS], equal: [[5, 3], GEARS] },
    // The machine must make gears for the inserters only from 7.5 inserters a second on. 5 gears: 5 + 7.5 - 3 / 2, 5 x 2 beside one
    // inserter, and (5 + 7.5) / 1.5. The inserters take half of their gears off the belt, at most 5.5, so the belt is not the limit.
    { name: "a second supply that is used up", raw: SECOND_SUPPLY, rates: [1, 3], first: [11, GEARS], second: [10, GEARS], equal: [[25, 3], GEARS] },
    // a transport belt takes 1.5 plates and a gear 2. Of 60: (60 - 12) / 1.5, (60 - 6) / 2, 60 / 3.5, however many copies share them.
    ...[1, 2].map((copies): Case => ({ name: `an input lane that the copies share, ${copies} copies`, raw: sharedSupply(copies) as ListBuild, rates: [4, 6],
        first: [32, ONE_LANE], second: [27, ONE_LANE], equal: [[120, 7], ONE_LANE] })),
    ...[1, 2].map((copies): Case => ({ name: `the lane at the end of an output line, ${copies} copies`, raw: ontoOneLine(copies), rates: [10, 20],
        first: [40, ONE_LANE], second: [50, ONE_LANE], equal: [30, ONE_LANE] })),
];

const exact = (rate: Most[0]) => typeof rate === "number" ? fraction(rate) : fraction(rate[0], rate[1]);

describe("the highest rate of each product and the highest equal rate agree with what refuses a build", () => {
    // the drops of these lines are read by the lines: the core's own answer is tested with the core
    beforeEach(() => registerOutputLinesPreflight(text => JSON.stringify({ ok: true, preflight: JSON.parse(text).output_lines.drops.map(
        ({ inserter, copy }: { inserter: number; copy: number }) => ({ inserter, copy, eligible: "graph" })) })));

    it.each(CASES)("$name", ({ raw, rates, first, second, equal }) => {
        const stated = withRates(raw, rates);
        const [one, other] = stated.setpoints.map(entry => itemRef(entry.item.name));
        for (const inOrder of [(build: ListBuild) => build, (build: ListBuild) => reversed(build)]) {
            const config = ConfigSchema.parse(inOrder(stated)) as Config;
            for (const [found, [rate, named], ratesAt] of [
                [highestRateOf(config, one), first, (it: number): Rates => [it, rates[1]]],
                [highestRateOf(config, other), second, (it: number): Rates => [rates[0], it]],
                [highestEqualRateOf(config), equal, (it: number): Rates => [it, it]],
            ] as const) {
                expect(found?.per_copy).toEqual(ratioOf(exact(rate).divide(raw.copies)));
                const most = decimalAtMost(exact(rate));
                expect(refusalOf(inOrder(withRates(raw, ratesAt(most))))).toBeNull();
                expect(refusalOf(inOrder(withRates(raw, ratesAt(most * (1 + 1e-6)))))?.toLowerCase()).toContain(named.toLowerCase());
            }
            // one answer for the setpoint, whoever asks
            expect(targetRateMaxOf(config)).toEqual(highestRateOf(config, config.setpoint.item));
        }
    });

    it("offers for the setpoint no more than a lane of one copy carries beside the other product", () => {
        // the hand of the gears carries 960/11 = 87.3 a second, and their lane 60 less the 20 sticks that share it
        const stated = withRates(ONTO_ONE_LANE, [10, 20]);
        expect(targetRateMaxOf(ConfigSchema.parse(stated) as Config)).toMatchObject({ per_copy_per_second: 40, cut: "lane" });
        expect([40, 40.00004].map(gears => refusalOf(withRates(stated, [gears, 20])))).toEqual([null, expect.stringContaining("lane 1 of belt 1")]);
    });

    it("has an equal rate that does not follow the stated rates, and a rate of one product that follows the other's", () => {
        for (const rates of [[1, 1], [0.1, 4.9], [40, 30]] as const) {
            expect(highestEqualRateOf(ConfigSchema.parse(withRates(RAILS, rates)) as Config)!.per_copy).toEqual({ numerator: 10, denominator: 3 });
        }
        // 5 sticks less half of the rails
        expect([1, 2, 4].map(rails => highestRateOf(ConfigSchema.parse(withRates(RAILS, [rails, 1])) as Config, itemRef("iron-stick"))!.per_copy_per_second)).toEqual([4.5, 4, 3]);
    });
});

describe("what limits the highest rate", () => {
    const direct = (gears: number, sticks: number) => ConfigSchema.parse(withRates(DIRECT, [gears, sticks])) as Config;
    const GEAR = itemRef("iron-gear-wheel"), STICK = itemRef("iron-stick");

    it("is not the other product where that is at its own most", () => {
        // 5 crafts of 2 plates a second are 2.5 gears: none is left, and the sticks still have their 5 a second
        expect(highestRateOf(direct(2.5, 1), STICK)).toMatchObject({ per_copy_per_second: 5, cut: "C1 machine:iron-stick", limit: null });
        expect(highestRateOf(direct(1, 5), GEAR)).toMatchObject({ per_copy_per_second: 2.5, cut: "C1 machine:iron-gear-wheel", limit: null });
    });

    it("is the other product, at a rate of 0, where that is above its own most", () => {
        for (const config of [direct(3, 1), direct(3, 8)]) {
            expect(highestRateOf(config, STICK)).toMatchObject({ per_copy_per_second: 0, cut: "C1 machine:iron-gear-wheel", limit: expect.stringContaining(GEARS) });
        }
    });

    it("is told with the words of the refusal where the configuration's own rates pass it", () => {
        for (const [raw, rates] of [[DIRECT, [3, 4]], [ONTO_ONE_LANE, [40, 40]], [sharedSupply(2), [20, 20]]] as const) {
            const stated = withRates(raw as ListBuild, rates);
            const { limit } = highestEqualRateOf(ConfigSchema.parse(stated) as Config)!;
            expect(limit).not.toBeNull();
            expect(refusalOf(stated)).toContain(limit);
        }
    });

    it("has no answer for an item that is no product, and holds a product that is not asked for", () => {
        expect(highestRateOf(direct(2, 4), itemRef("iron-plate"))).toBeNull();
        expect(highestEqualRateOf(direct(2, 4), [STICK, itemRef("iron-plate")])).toBeNull();
        expect(highestEqualRateOf(direct(2, 4), [STICK])).toEqual(highestRateOf(direct(2, 4), STICK));
    });
});

describe("a build of one product that it takes back in part", () => {
    /** The sticks of `sticksAndRails` alone. Inserter 5 puts the rails into an infinity chest, which takes them all. */
    const sticksAlone = (sticks: number, crafting_speed: number) => {
        const { setpoints, copies, ...raw } = atSpeed(sticksAndRails(sticks, 1), crafting_speed);
        return {
            ...raw, setpoint: { ...setpoints[0], copies },
            belts: [{ ...raw.belts[0], lanes: [raw.belts[0].lanes[0], lane(null)] }],
            chests: [...raw.chests, { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
            inserters: raw.inserters.map(it => it.id === 5 ? { ...it, sink: at("chest", 2) } : it),
        };
    };

    // nothing asks for rails: the sticks have the whole machine, 5 a second, and the whole hand, 960/11
    it.each([["machine", 1.25, 5, STICKS], ["inserter", 50, [960, 11], "Inserter 2"]] as const)("has the %s as its limit", (_, speed, rate, named) => {
        const config = ConfigSchema.parse(sticksAlone(1, speed)) as Config;
        for (const found of [targetRateMaxOf(config), highestRateOf(config, itemRef("iron-stick")), highestEqualRateOf(config)]) {
            expect(found?.per_copy).toEqual(ratioOf(exact(rate)));
        }
        const most = decimalAtMost(exact(rate));
        expect(refusalOf(sticksAlone(most, speed))).toBeNull();
        expect(refusalOf(sticksAlone(most * (1 + 1e-6), speed))).toContain(named);
    });
});

describe("rates that a configuration states for the lanes of two belts", () => {
    /** Two fast machines of sticks, each with an inserter and a belt of its own, and 2 gears a second as the setpoint */
    const uneven = (first: number, second: number) => {
        const { setpoints: [gears], copies, ...raw } = atSpeed(gearsAndSticksOfTwoMachines("a belt for each machine", 1, 2, 4), 50, 2, 3);
        const rates = new Map([[1, first], [2, second]]);
        return { ...raw, setpoint: { ...gears, copies }, belts: raw.belts.map(belt => ({ ...belt, strategy: "export",
            lanes: belt.lanes.map(it => (it as { ingredient: { name: string } | null }).ingredient?.name === "iron-stick" ? { ...it, consumption_per_second: rates.get(belt.id) } : it) })) };
    };

    it("are judged by their sum, and the highest rate keeps their shares", () => {
        // an inserter carries 960/11 = 87.3 a second. Belt 1 asks for 100 and the two for 160, of 174.5.
        expect(refusalOf(uneven(100, 60))).toBeNull();
        expect(refusalOf(uneven(100, 80))).toMatch(/Inserters 4 and 5 .* onto belts 1 and 2 /);
        for (const [first, second] of [[100, 60], [80, 48], [200, 120]]) {
            expect(highestRateOf(ConfigSchema.parse(uneven(first, second)) as Config, itemRef("iron-stick"))!.per_copy).toEqual({ numerator: 1920, denominator: 11 });
        }
        const most = 1920 / 11;
        expect([1 - 1e-9, 1 + 1e-6].map(part => refusalOf(uneven(most * part * 5 / 8, most * part * 3 / 8)) === null)).toEqual([true, false]);
    });
});

describe("two products that one inserter carries out of a chest", () => {
    // machine 1 makes gears and machine 2 sticks, both at speed 1: 2 crafts a second, so 2 gears and 4 sticks
    const shared = (gears: number, sticks: number, first: "gears" | "sticks"): object => {
        const products = [["iron-gear-wheel", gears], ["iron-stick", sticks]] as const;
        const [target] = first === "gears" ? products : [...products].reverse();
        return {
            setpoint: { item: item(target[0]), items_per_second: target[1], copies: 1 },
            machines: products.map(([name], index) => ({ id: index + 1, recipe: item(name), productivity: 0, crafting_speed: 1 })),
            belts: [{ ...turbo(1, ...products.map(([name, rate]) => lane(name, name === target[0] ? {} : { consumption_per_second: rate }))), strategy: "export" }],
            chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: item("iron-plate"), request_count: 200 }] }, { id: 2, type: "car" }],
            inserters: [arm(1, at("chest", 1), at("machine", 1)), arm(2, at("chest", 1), at("machine", 2)), arm(3, at("machine", 1), at("chest", 2)), arm(4, at("machine", 2), at("chest", 2)),
                arm(5, at("chest", 2), at("belt", 1), "iron-gear-wheel", "iron-stick")],
        };
    };

    it.each(["gears", "sticks"] as const)("each have the limit of their own machine, %s as the setpoint", first => {
        const config = ConfigSchema.parse(shared(1, 1, first)) as Config;
        expect(highestRateOf(config, itemRef("iron-gear-wheel"))).toMatchObject({ per_copy_per_second: 2, cut: "C1 machine:iron-gear-wheel" });
        expect(highestRateOf(config, itemRef("iron-stick"))).toMatchObject({ per_copy_per_second: 4, cut: "C1 machine:iron-stick" });
        expect(highestEqualRateOf(config)).toMatchObject({ per_copy_per_second: 2, cut: "C1 machine:iron-gear-wheel" });
        expect(refusalOf(shared(1, 4, first))).toBeNull();
        expect(refusalOf(shared(1, 4.000004, first))).toContain("Machine 2 (iron stick)");
        expect(refusalOf(shared(2, 2, first))).toBeNull();
        expect(refusalOf(shared(2.000002, 2, first))).toContain(GEARS);
    });
});
