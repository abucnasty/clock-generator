import * as O from "fp-ts/Option";
import { rateDecimal, type SetpointRate } from "../../config/setpoint-rate";
import { suggestedTargetOf } from "../../config/suggested-target";
import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { FeasibilityError } from "../../config";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import { ConfigSchema } from "../../config/schema";
import { assertFeasible } from "./feasibility/assert-feasible";
import { sharedLaneSupplyIssues } from "../../config/lane-capacity-validator";
import { targetRateMaxOf } from "./max-rate";

const withRate = (config: Config, items_per_second: number): Config =>
    ConfigSchema.parse({ ...config, setpoint: { ...config.setpoint, items_per_second } });

/** Whether the feasibility pass refuses the config, or the copies take more from a lane they share than it gets */
function refused(config: Config): boolean {
    try {
        assertFeasible(config);
    } catch (error) {
        if (error instanceof FeasibilityError) return true;
        throw error;
    }
    return sharedLaneSupplyIssues(config).length > 0;
}

/** The most one copy's target can be, over all copies, rounded down to the thousandth as a player types it */
const typedMax = (config: Config, max: number): number => Math.floor(max * config.setpoint.copies * 1000) / 1000;

describe("the most a target can be agrees with the feasibility pass and the shared-lane refusal over the samples", () => {
    const samples = Object.entries(config_paths);
    it.each(samples)("%s: the pass accepts the maximum and refuses above it", async (_key, file) => {
        const config = await loadConfigFromFile(file) as Config;
        const max = targetRateMaxOf(config);
        // the sample's own target is carried: it is never above the maximum
        expect(refused(config)).toBe(false);
        if (max === null) return;
        const total = max.per_copy_per_second * config.setpoint.copies;
        expect(total).toBeGreaterThanOrEqual(rateDecimal(config.setpoint.items_per_second) * (1 - 1e-9));
        expect(refused(withRate(config, typedMax(config, max.per_copy_per_second)))).toBe(false);
        expect(refused(withRate(config, Math.ceil(total * 1000 + 1) / 1000))).toBe(true);
        expect(max.limit).toBeNull();
    });
});

describe("the ore voider", () => {
    let config: Config;
    beforeAll(async () => { config = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_OVERBEACONED) as Config; });
    it("is refused above 480 a second, by the inserters that bring the ore in", () => {
        const max = targetRateMaxOf(config)!;
        expect(max.per_copy_per_second).toBe(480);
        expect(max.cut).toBe("C7 inserters");
        expect(refused(withRate(config, 480))).toBe(false);
        expect(refused(withRate(config, 480.01))).toBe(true);
    });
    it("says what stops a target above it", () => {
        const max = targetRateMaxOf(withRate(config, 500))!;
        expect(max.limit).toContain("Inserters 3, 4, 5 and 6 can bring at most 480 a second of iron ore into the build");
    });
});

describe("a lane the copies share, beside an export at a fixed rate", () => {
    const n = (name: string) => ({ name, quality: "normal" });
    const at = (end: string) => ({ type: end.split(" ")[0], id: Number(end.split(" ")[1]) });
    const arm = (id: number, source: string, sink: string) => ({ id, source: at(source), sink: at(sink), prototype: "stack-inserter", quality: "legendary", stack_size: 16 });
    const lane = (item: string, supply_rate: number) => ({ ingredient: n(item), stack_size: 4, supply_rate, sharing: "shared", lane_end: { kind: "dead_end" } });
    const exportBelt = (item: string, rate: number) => ({ id: 2, type: "turbo-transport-belt", strategy: "export",
        lanes: [{ ingredient: n(item), stack_size: 4, consumption_per_second: rate, sharing: "per_copy" }, { ingredient: null, stack_size: 4, sharing: "per_copy" }] });
    const chests = [{ id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }];
    const maker = (id: number, name: string) => ({ id, recipe: n(name), prototype: "assembling-machine-3", crafting_speed: 30, productivity: 0 });
    /** Transport belts, with gears exported: each copy takes 1.5 plates a belt, and 2 a gear */
    const build = (rate: SetpointRate, { copies = 2, supply = 60, gears = 10 } = {}): Config => ConfigSchema.parse({ format: 2,
        setpoint: { item: n("transport-belt"), items_per_second: rate, copies },
        machines: [maker(1, "iron-gear-wheel"), maker(2, "transport-belt")], chests,
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-plate", supply), { ingredient: null, stack_size: 4 }] },
            ...(gears > 0 ? [exportBelt("iron-gear-wheel", gears)] : [])],
        inserters: [arm(1, "belt 1", "machine 1"), arm(2, "belt 1", "machine 2"), arm(3, "machine 1", "machine 2"), arm(5, "machine 2", "chest 1"),
            ...(gears > 0 ? [arm(4, "machine 1", "belt 2")] : [])] });
    const accepted = (config: Config) => sharedLaneSupplyIssues(config).length === 0;
    const pair = (numerator: number, denominator: number) => ({ numerator, denominator });

    it.each<SetpointRate>([40, 20, 13, 10, pair(40, 1), pair(40, 3), pair(1, 7)])("names the same rate at a target of %j", rate => {
        expect(targetRateMaxOf(build(rate))).toMatchObject({ per_copy: pair(20, 3), cut: "shared lane" });
        expect(targetRateMaxOf(build(rate, { copies: 1 }))!.per_copy).toEqual(pair(80, 3));
        expect(targetRateMaxOf(build(rate, { gears: 0 }))!.per_copy).toEqual(pair(20, 1));
    });

    it("is the rate up to which the check accepts a target", () => {
        expect([13.33, pair(40, 3), 13.34].map(rate => accepted(build(rate)))).toEqual([true, true, false]);
    });

    it.each([38, 40])("is 0 where the export alone uses a supply of %d, with the limit named", supply => {
        for (const rate of [40, 0.1, pair(1, 10)]) {
            expect(accepted(build(rate, { supply }))).toBe(false);
            expect(targetRateMaxOf(build(rate, { supply }))).toMatchObject({ per_copy_per_second: 0, cut: "shared lane", limit: expect.stringContaining(`Its supply rate is ${supply} a second.`) });
        }
    });

    it.each([[2, 40.705, 0.47], [1, 20.705, 0.47], [2, 40.03, 0.02]])("accepts the round rate at the limit of a supply that is no exact decimal: %d copies, %d a second", (copies, supply, total) => {
        const max = targetRateMaxOf(build(100, { copies, supply }))!;
        expect(max.per_copy_per_second * copies).toBeCloseTo(total, 9);
        expect([total, total + 0.000001].map(rate => accepted(build(rate, { copies, supply })))).toEqual([true, false]);
    });

    it("names a very small rate, and 0 only where no target holds", () => {
        // two copies at 3 plates a belt with its gear
        expect(targetRateMaxOf(build(1, { gears: 0, supply: 0.000015 }))!.per_copy_per_second).toBeCloseTo(0.000005, 12);
        expect(targetRateMaxOf(build(1, { supply: 40.000015 }))!.per_copy_per_second).toBeCloseTo(0.000005, 12);
        expect(targetRateMaxOf(build(1, { gears: 0, supply: 1.5e-9 }))!.per_copy_per_second).toBeCloseTo(5e-10, 14);
        expect(targetRateMaxOf(build(1, { copies: 1000, gears: 0, supply: 1.5e-9 }))!.per_copy).toEqual(pair(1, 1e12));
        expect(targetRateMaxOf(build(1, { supply: 40.0000000015 }))!.per_copy_per_second).toBeCloseTo(5e-10, 13);
        expect(targetRateMaxOf(build(1, { supply: 40 }))!.per_copy_per_second).toBe(0);
    });

    it("counts a rate up to 2^-40 a second for each copy as 0, though the check accepts it", () => {
        // 7.5e-13 a second for each of two copies: one item in 42,000 years
        const config = { gears: 0.00001, supply: 0.00004000000225 };
        expect(accepted(build(1.5e-12, config))).toBe(true);
        expect(targetRateMaxOf(build(1, config))!.per_copy_per_second).toBe(0);
        expect(targetRateMaxOf(build(1, { ...config, supply: 0.00004 }))!.per_copy_per_second).toBe(0);
    });

    it("finds the rate where a need does not grow in a straight line: fuel is rounded up to parts of a hand", () => {
        const steel = (rate: number) => ConfigSchema.parse({ format: 2, setpoint: { item: n("steel-plate"), items_per_second: rate, copies: 2 }, chests,
            machines: [{ id: 1, recipe: n("iron-plate"), prototype: "steel-furnace", crafting_speed: 200, productivity: 0, fuel: n("coal") },
                { id: 2, recipe: n("steel-plate"), prototype: "electric-furnace", crafting_speed: 400, productivity: 0 }],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-ore", 120), lane("coal", 16)] }, exportBelt("iron-plate", 10)],
            inserters: [arm(1, "belt 1", "machine 1"), arm(2, "machine 1", "machine 2"), arm(3, "machine 1", "belt 2"), arm(4, "machine 2", "chest 1")] }) as Config;
        for (const rate of [2, 7, 33]) {
            // 120 of ore, less 2 x 10 for the plates taken out, at 5 a steel plate
            const most = targetRateMaxOf(steel(rate))!.per_copy_per_second;
            // at 20 itself the coal is rounded up to more than the lane gets: the named rate is a little lower, so that no rounding makes 20 of it
            expect(most).toBeCloseTo(10, 3);
            expect(most * 2).toBeLessThan(20 * (1 - 1e-6));
            expect([most * 2, 19.99, 19, 20, 20.001].map(total => accepted(steel(total)))).toEqual([true, true, true, false, false]);
        }
    });

    it("suggests for a paste a rate that the check accepts, and never 0", () => {
        const suggestedAt = (supply: number, whole_build = true) => {
            const { machines, inserters, belts, chests, setpoint } = build(1, { copies: 1, supply });
            const { target } = O.toNullable(suggestedTargetOf({ ...setpoint, items_per_second: 100 }, machines, { inserters, belts }, whole_build ? { chests: chests ?? [], drills: [] } : undefined))!;
            return target.items_per_second;
        };
        expect(suggestedAt(60)).toBeCloseTo(80 / 3, 9);
        for (const supply of [60, 70, 57.3, 20.0000001]) expect(accepted(build(suggestedAt(supply), { copies: 1, supply }))).toBe(true);
        expect(suggestedAt(20.0000001)).toBeGreaterThan(0);
        for (const supply of [18, 20]) expect(suggestedAt(supply)).toBe(suggestedAt(supply, false));
    });
});
