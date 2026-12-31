import { createEntityRegistryFromConfig } from "./config-registry";
import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { test_config_paths } from "../../../tests/configs/paths";
import { loadConfigFromFile, parseConfig } from "../../config/loader";
import { FactorioDataService } from "../../data";
import { itemRef } from "../../data/item-ref";
import { byProductClockFor, byProductOnlyInserters, fuelDeliveryTicks, fuelOnlyInserters, isByProductOnlyInserter, alwaysEnabledInserters, largestDivisorAtMost, loopInserters, sharedFuelClockTicks, unplannedInserterClocks, windowsOfClock } from "./unplanned-inserter-clock";
import { Entity, EntityId, Inserter, Machine } from "../../entities";

beforeAll(() => {
    FactorioDataService.findRecipeOrThrow("iron-gear-wheel");
});

describe("largestDivisorAtMost", () => {
    it("is the largest divisor of the period that is not above the limit", () => {
        expect(largestDivisorAtMost(960, 117)).toBe(96);
        expect(largestDivisorAtMost(960, 96)).toBe(96);
        expect(largestDivisorAtMost(960, 95)).toBe(80);
        expect(largestDivisorAtMost(97, 50)).toBe(1);
    });

    it("is null when no divisor is at least the minimum", () => {
        expect(largestDivisorAtMost(960, 20, 25)).toBeNull();
        expect(largestDivisorAtMost(97, 50, 25)).toBeNull();
    });
});

describe("fuel clocks", () => {
    const registryOf = async (bonus?: number) => {
        const config = await loadConfigFromFile(test_config_paths.BIOCHAMBER_FUEL);
        const machines = config.machines.map(machine => ({ ...machine, energy_consumption_bonus: bonus ?? machine.energy_consumption_bonus }));
        return createEntityRegistryFromConfig({ ...config, machines });
    };

    it("finds the inserters that only fill a fuel slot", async () => {
        const registry = await registryOf();
        expect(fuelOnlyInserters(registry).map(inserter => inserter.entity_id.id)).toEqual(["inserter:3"]);
    });

    it("repeats on a clock of its own, nearly as seldom as the fuel slot's limit lasts", async () => {
        // 926% energy consumption: 2.565 nutrients a second. The slot is filled up to what that burns in 192 ticks,
        // 9 nutrients, which last 210 ticks: 196 with the 14 a hand takes to arrive taken off
        const registry = await registryOf();
        const inserter = fuelOnlyInserters(registry)[0];
        expect(fuelDeliveryTicks(inserter, registry, { name: "nutrients", quality: "normal" })).toBe(14);
        const clock = unplannedInserterClocks(registry, 960).get("inserter:3")!;

        expect(clock.own_clock).toBe(true);
        // the longest divisor of the 960 tick window cycle that is no longer
        expect(clock.modulus).toBe(192);
        expect(clock.window.end_inclusive).toBeLessThan(clock.modulus);
    });

    it("looks less often at the slot of a machine that crafts part of the time", async () => {
        const registry = await registryOf();
        // crafting 80% of the time burns the 9 nutrients in 210 / 0.8 ticks, less the 10% the share is counted higher
        // and the 14 ticks of a hand: 225
        const clock = unplannedInserterClocks(registry, 960, new Map([["machine:1", 0.8]])).get("inserter:3")!;
        expect(clock.modulus).toBeLessThanOrEqual(225);
        expect(clock.modulus).toBeGreaterThanOrEqual(225 / 1.05);
        // a share of nearly all the time is not counted over all the time
        expect(unplannedInserterClocks(registry, 960, new Map([["machine:1", 0.99]])).get("inserter:3")!.modulus).toBe(192);
    });

    it("is as seldom as the fuel lasts when the period is not a whole number of ticks, with a clock of its own", async () => {
        const registry = await registryOf();
        expect(unplannedInserterClocks(registry, 960.5).get("inserter:3")!.modulus).toBe(196);
    });

    it("is made from the ticks the fuel lasted in a run, where that is known", async () => {
        const registry = await registryOf();
        const measured = unplannedInserterClocks(registry, 960.5, new Map(), new Map([["machine:1", 180]])).get("inserter:3")!;
        expect(measured.modulus).toBe(180 - 14);
    });

    it("swings more often for a machine that burns fuel faster", async () => {
        const slow = unplannedInserterClocks(await registryOf(0), 960).get("inserter:3")!;
        const fast = unplannedInserterClocks(await registryOf(926.17), 960).get("inserter:3")!;
        expect(fast.modulus).toBeLessThan(slow.modulus);
    });

    // at this consumption the slot is filled up to far more than a hand, so a hand is what it is sure to hold
    it("says when one inserter cannot keep a machine fuelled", async () => {
        const registry = await registryOf(100000);
        expect(() => unplannedInserterClocks(registry, 960)).toThrow(/Inserter 3 cannot keep up: 16 nutrients in the fuel slot of machine:1 lasts/);
    });
});

describe("by-product clocks", () => {
    // the rocket fuel build: jellynut-processing makes jelly for two machines and jellynut-seed at 2% on the side
    const registryOf = async () => {
        const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        return createEntityRegistryFromConfig(config);
    };

    it("finds the inserter that only takes a by-product no machine uses", async () => {
        const registry = await registryOf();
        const inserters = byProductOnlyInserters(registry);
        expect(inserters).toHaveLength(1);
        expect(Array.from(inserters[0].filtered_items)).toEqual([{ name: "jellynut-seed", quality: "normal" }]);
        expect(isByProductOnlyInserter(registry, inserters[0])).toBe(true);
    });

    it("does not take an inserter of the main product for one of a by-product", async () => {
        const registry = await registryOf();
        const jelly_inserter = registry.getAll().filter(Entity.isInserter)
            .find(inserter => inserter.filtered_items.has({ name: "jelly", quality: "normal" }))!;
        expect(isByProductOnlyInserter(registry, jelly_inserter)).toBe(false);
    });

    it("looks at the machine at least as often as a hand of the by-product builds up, on a divisor of the period", async () => {
        const registry = await registryOf();
        const window_cycle_ticks = 128;
        const clock = unplannedInserterClocks(registry, window_cycle_ticks).get(byProductOnlyInserters(registry)[0].entity_id.id)!;

        expect(clock.kind).toBe("by-product");
        expect(window_cycle_ticks % clock.modulus).toBe(0);
        // the seed is made at about 0.047 a tick at most, so a hand of 8 builds up in about 171 ticks, but the stack of 10
        // only has room for 2 over a hand: the machine is looked at at least every 2 / 0.047 = 42 ticks
        expect(clock.modulus).toBeLessThanOrEqual(42);
        expect(clock.modulus).toBe(32);
        // a short look, not a long wait at the machine
        expect(clock.window.end_inclusive - clock.window.start_inclusive + 1).toBeLessThan(clock.modulus);
    });

    it("comes back before more than one hand builds up, also where the stack has room for more", async () => {
        // about 0.047 seeds a tick: with a hand of 4 the stack has room for 6, but the inserter takes only 4 a window, so the
        // window repeats within 4 / 0.047 = 85 ticks, not 128. A hand of 1 waits 21 ticks, not 192
        for (const [hand, modulus] of [[4, 84], [1, 21]]) {
            const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
            config.inserters.find(it => it.id === 11)!.stack_size = hand;
            expect(unplannedInserterClocks(createEntityRegistryFromConfig(config), 2688).get("inserter:11")!.modulus).toBe(modulus);
        }
    });

    it("uses the time a hand takes to build up when no divisor of the period fits the stack's room", async () => {
        const registry = await registryOf();
        const inserter = byProductOnlyInserters(registry)[0];
        const machine = registry.getEntityByIdOrThrow(inserter.source.entity_id) as Machine;
        // 118 ticks (2 x 59) has the divisors 1, 2, 59 and 118: none from a swing's time to 42, but 59 is within the 171
        // ticks a hand takes
        const clock = byProductClockFor(inserter, machine, registry, 118);
        expect(118 % clock.modulus).toBe(0);
        expect(clock.modulus).toBeGreaterThan(42);
        expect(clock.modulus).toBeLessThanOrEqual(171);
    });

    // one machine at speed 1 whose by-product keeps ingredients out from less than a stack, with an inserter for each product
    const byProductClockOf = async (recipe: string, main: string, by_product: string, hand: number, window_cycle_ticks: number, crafting_speed = 1) => {
        const fromMachine = (id: number, item: string, stack_size: number) =>
            ({ id, source: { type: "machine", id: 1 }, sink: { type: "belt", id }, filters: [itemRef(item)], stack_size });
        const registry = createEntityRegistryFromConfig(await parseConfig(JSON.stringify({
            setpoint: { item: itemRef(main), items_per_second: 0.01, copies: 1 },
            machines: [{ id: 1, recipe: { name: recipe, quality: "normal" }, crafting_speed, productivity: 0 }],
            belts: [main, by_product].map((item, k) => ({ id: k + 1, type: "turbo-transport-belt",
                lanes: [{ ingredient: itemRef(item), stack_size: 4 }, { ingredient: itemRef(item), stack_size: 4 }] })),
            inserters: [fromMachine(1, main, 16), fromMachine(2, by_product, hand)], chests: [],
        })));
        return unplannedInserterClocks(registry, window_cycle_ticks).get("inserter:2")!;
    };

    it("comes back before the by-product reaches an output block that is less than its stack", async () => {
        // 0.007 uranium-235 a craft of 720 ticks: one in 102,857 ticks. From 2 the centrifuge takes no ore, so the inserter
        // looks once for each, where a hand of 16 or the stack of 100 would let it wait the whole window cycle
        expect((await byProductClockOf("uranium-processing", "uranium-238", "uranium-235", 16, 1_000_000)).modulus).toBe(100_000);
        // 4 copper ore a craft of 300 ticks, blocked from 8: once a craft, also where a hand of 2 has to look twice
        expect((await byProductClockOf("advanced-metallic-asteroid-crushing", "iron-ore", "copper-ore", 16, 3_000)).modulus).toBe(300);
        expect((await byProductClockOf("advanced-metallic-asteroid-crushing", "iron-ore", "copper-ore", 2, 3_000)).modulus).toBe(150);
    });

    // the decimal of a speed is rounded either way: the tick of a by-product must not be lost where it is a hair under a whole number
    it.each([[64.51612903225806, 93], [61.855670103092784, 97], [89.55223880597015, 67]])(
        "keeps a whole number of ticks at a speed of %d", async (crafting_speed, modulus) => {
            // 0.02 seeds a craft of a second: a hand of 2 builds up in 6000 / speed ticks, whether the decimal is rounded up or down
            expect((await byProductClockOf("yumako-processing", "yumako-mash", "yumako-seed", 2, modulus, crafting_speed)).modulus).toBe(modulus);
        });

    it("says when one inserter cannot keep up", async () => {
        // a hand of 2 seeds lasts 42 ticks: a cycle of 43 needs two windows for it, and two swings of 26 do not fit
        expect(await seedWindows(43, 2).catch((error: Error) => error.message)).toBe("Inserter 11 cannot keep up: a hand of jellynut-seed the machine makes "
            + "lasts 42 ticks and a swing takes 26 (and no divisor of the 43 tick clock fits between them). Add another inserter or raise its stack size.");
        // and one seed comes faster than a swing
        await expect(seedWindows(211, 1)).rejects.toThrow(/cannot keep up: a hand of jellynut-seed the machine makes lasts 21 ticks and a swing takes 25\./);
    });

    /** The windows of the seed inserter of the rocket fuel build, as a fast inserter with this hand */
    const seedWindows = async (window_cycle_ticks: number, hand: number) => {
        const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        Object.assign(config.inserters.find(it => it.id === 11)!, { stack_size: hand, prototype: "fast-inserter", quality: "normal" });
        return windowsOfClock(unplannedInserterClocks(createEntityRegistryFromConfig(config), window_cycle_ticks).get("inserter:11")!);
    };

    // 211 is prime and the others are not whole, so no divisor fits; 84.5 has two windows 42 ticks apart and then 42.5, a tick too late
    it.each([[211, 6], [210.5, 6], [97.5, 3], [84.5, 3]])("has windows a hand apart in a window cycle of %d ticks, also over its end", async (window_cycle_ticks, count) => {
        const windows = await seedWindows(window_cycle_ticks, 2);
        expect(windows).toHaveLength(count);
        for (const cycle_ticks of [Math.floor(window_cycle_ticks), Math.ceil(window_cycle_ticks)]) {
            const starts = [...windows.map(it => it.start_inclusive), cycle_ticks + windows[0].start_inclusive];
            for (const gap of starts.slice(1).map((start, index) => start - starts[index])) {
                expect(gap).toBeGreaterThanOrEqual(26);
                expect(gap).toBeLessThanOrEqual(42);
            }
        }
        // whole ticks inside the cycle, long enough for the pickup of a tick and its slack
        expect(windows.every(it => Number.isInteger(it.start_inclusive) && it.end_inclusive - it.start_inclusive === 4)).toBe(true);
        expect(windows.at(-1)!.end_inclusive).toBeLessThan(Math.floor(window_cycle_ticks));
    });
});

describe("sharedFuelClockTicks", () => {
    const fuelClocks = (...burn_interval_ticks: number[]) => burn_interval_ticks.map(ticks => ({ burn_interval_ticks: ticks, swing_ticks: 12 }));
    const moduliOf = (shared: number, ...burn_interval_ticks: number[]) => burn_interval_ticks.map(ticks => largestDivisorAtMost(shared, ticks, 12));

    it("is the fewest periods whose divisors enable at most 5% more often than the fuel needs", () => {
        // the rocket fuel build: 5 nutrients last 95 ticks in two machines and 138 in the third
        const shared = sharedFuelClockTicks(128, fuelClocks(95, 95, 138))!;
        expect(shared).toBe(23 * 128);
        expect(moduliOf(shared, 95, 138)).toEqual([92, 128]);
        // 11 window cycles give 88 and 128, 8% more enables than 95 and 138
        expect(moduliOf(11 * 128, 95, 138)).toEqual([88, 128]);
    });

    it("is the same count for a period that divides another", () => {
        expect(sharedFuelClockTicks(64, fuelClocks(95, 95, 138))).toBe(23 * 128);
    });

    it("is the period when its own divisors are close enough", () => {
        expect(sharedFuelClockTicks(960, fuelClocks(96))).toBe(960);
        expect(sharedFuelClockTicks(960, fuelClocks(97))).toBe(960);
    });

    it("is the count that enables the least when none up to 10 minutes is within 5%", () => {
        // no count of 9000 ticks up to 10 minutes has a divisor from 91 to 95: 90 it is, 5.6% more enables, in one window cycle
        const shared = sharedFuelClockTicks(9000, fuelClocks(95))!;
        expect(shared).toBe(9000);
        expect(moduliOf(shared, 95)).toEqual([90]);
        // 7201 = 19 x 379: one window cycle has 19 only, and 4 window cycles have 76, the longest any count up to 10 minutes has
        expect(sharedFuelClockTicks(7201, fuelClocks(200))).toBe(4 * 7201);
        expect(moduliOf(4 * 7201, 200)).toEqual([76]);
    });

    it("is null when no count up to 10 minutes has a divisor for a fuel clock", () => {
        // 30011 is prime, with no divisor from a swing's 12 ticks to 95, and two window cycles are over 10 minutes
        expect(sharedFuelClockTicks(30011, fuelClocks(95))).toBeNull();
    });

    it("is null without fuel clocks or for a period that is not a whole number of ticks", () => {
        expect(sharedFuelClockTicks(128, [])).toBeNull();
        expect(sharedFuelClockTicks(128.5, fuelClocks(95))).toBeNull();
    });
});

describe("inserters of a loop of machines", () => {
    it("are the ones between machines that feed each other", async () => {
        const registry = createEntityRegistryFromConfig(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250));
        expect(loopInserters(registry).map(inserter => inserter.entity_id.id).sort()).toEqual(["inserter:5", "inserter:8"]);
    });

    it("are left always enabled, as are the inserters taking eggs from the loop to the science machine", async () => {
        const registry = createEntityRegistryFromConfig(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250));
        expect(alwaysEnabledInserters(registry).map(inserter => inserter.entity_id.number).sort((a, b) => a - b))
            .toEqual([5, 8, 9, 10]);
    });

    it("leave the clock of an inserter that takes from a machine outside the loop: nutrients for the egg machines", async () => {
        const registry = createEntityRegistryFromConfig(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250));
        const always_enabled = alwaysEnabledInserters(registry).map(inserter => inserter.entity_id.id);
        for (const id of ["inserter:3", "inserter:4", "inserter:6", "inserter:7"]) {
            expect(always_enabled).not.toContain(id);
        }
    });

    it("are none in a build without a loop", async () => {
        const registry = createEntityRegistryFromConfig(await loadConfigFromFile(config_paths.ROCKET_FUEL_60));
        expect(alwaysEnabledInserters(registry)).toEqual([]);
        expect(loopInserters(registry)).toEqual([]);
    });

    it.each([
        { name: "a machine that feeds itself", ends: [[1, 1], [1, 2]], in_a_loop: [1], always_enabled: [1, 2] },
        // inserter 3 goes from the first loop to the second and none comes back
        { name: "two loops joined one way", ends: [[1, 2], [2, 1], [2, 3], [3, 4], [4, 3]], in_a_loop: [1, 2, 4, 5], always_enabled: [1, 2, 3, 4, 5] },
        { name: "two ways to the same machine and no loop", ends: [[1, 2], [1, 3], [2, 4], [3, 4]], in_a_loop: [], always_enabled: [] },
    ])("$name", ({ ends, in_a_loop, always_enabled }) => {
        const machines = [1, 2, 3, 4].map(id => ({ entity_id: EntityId.forMachine(id) }) as Machine);
        const inserters = ends.map(([source, sink], at) => ({ entity_id: EntityId.forInserter(at + 1),
            source: { entity_id: EntityId.forMachine(source) }, sink: { entity_id: EntityId.forMachine(sink) } }) as Inserter);
        const registry = { getAll: () => [...machines, ...inserters] };
        expect(loopInserters(registry).map(inserter => inserter.entity_id.number)).toEqual(in_a_loop);
        expect(alwaysEnabledInserters(registry).map(inserter => inserter.entity_id.number)).toEqual(always_enabled);
    });
});
