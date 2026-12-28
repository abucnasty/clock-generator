import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { gearsThroughBuffer } from "../../../tests/configs/gears-through-buffer";
import { gearsThroughRing } from "../../../tests/configs/gears-through-ring";
import { parseConfigFromObject } from "../../config/config-browser";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile, parseConfig } from "../../config/loader";
import type { Config } from "../../config/schema";
import { corePrepare } from "./core-check";
import Fraction, { fraction } from "../../data-types/fraction";
import { itemRef, sameItem } from "../../data/item-ref";
import type { MachineNode, PlannerFacts } from "../../data-types/planner-facts";
import { Entity } from "../../entities";
import { plannerGraphOf } from "../graph/build-graph";
import { madeTargetBalance } from "../sequence/cycle/cycle-transfers";
import { outputPathOf } from "../sequence/cycle/swing-counts";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { validateConfig } from "./validate-config";
import { TargetProductionRate } from "../generate/target-production-rate";
import { balanceBuildOf, balanceOf, loopUsesAll, windowCycleCyclesOf } from "./balance";

/** The balance of a config at so many output swings a cycle in hands of 16, with the cycle's exact ticks */
function madeBalanceAt(config: Config, swings: Fraction) {
    const registry = createEntityRegistryFromConfig(config);
    const target = TargetProductionRate.fromConfig(config.setpoint);
    const machines = registry.getAll().filter(Entity.isMachine).filter(it => sameItem(it.output.item_name, target.machine_production_rate.item));
    const ticks = fraction(16).divide(target.machine_production_rate.amount_per_tick.divide(machines.length)).multiply(swings);
    return { ticks, balance: madeTargetBalance(machines, registry, config, swings, 16, ticks) };
}

describe("the balance equations of accumulator 640", () => {
    // per copy 320/9 accumulators a second from two electromagnetic plants; iron from one foundry into both plants and both
    // battery plants, copper from another into the battery plants, batteries from each battery plant into one plant
    it("give the smallest period of whole hands: 486 ticks, 288 accumulators, hands of 9, 12, 30, 10 and 10", async () => {
        const { ticks, balance } = madeBalanceAt(await loadConfigFromFile(config_paths.ACCUMULATOR_320) as Config, fraction(1));
        // Both battery plants consume iron, so they precede the iron foundry despite its earlier registry entry.
        expect([...balance.made.keys()]).toEqual(["machine:1", "machine:2", "machine:4", "machine:5", "machine:3", "machine:6"]);
        expect(ticks.toString()).toBe("54");
        const cycles = windowCycleCyclesOf(balance.transfers);
        expect(ticks.multiply(cycles).toString()).toBe("486");
        const hands = Object.fromEntries(balance.transfers.map(it => [it.entity, it.total.multiply(cycles).toString()]));
        expect(hands).toEqual({
            // output, iron into each accumulator plant, batteries into each, iron into each battery plant, copper into each
            "inserter:1": "9", "inserter:2": "9",
            "inserter:3": "12", "inserter:4": "12",
            "inserter:6": "30", "inserter:8": "30",
            "inserter:5": "10", "inserter:7": "10",
            "inserter:9": "10", "inserter:10": "10",
        });
        // 9 hands of 16 out of each plant
        const made = ["machine:1", "machine:2"].reduce((sum, machine) => sum.add(balance.made.get(machine)!), fraction(0));
        expect(made.multiply(cycles).toString()).toBe("288");
        // every hand of a window cycle is whole; the crafts need not be: 4/3 of the battery plants' a cycle at +200% productivity
        expect(balance.transfers.every(it => it.items.every(item => item.hands.multiply(cycles).get_denominator === 1))).toBe(true);
    });
});

describe("a ring of chests and belts that inserters pass an item around", () => {
    /** Every inserter's hands a cycle of 32 gears, which take 4 hands of plates; without the inserter of the gears */
    const handsOf = (...arms: Parameters<typeof gearsThroughRing>[0]) => Object.fromEntries(madeBalanceAt(gearsThroughRing(arms), fraction(2)).balance.transfers
        .filter(it => it.entity !== "inserter:90").map(it => [Number(it.entity.split(":")[1]), it.total.toDecimal()]));

    it("gives no share to the inserter that only brings plates back", () => {
        const from_stock = [1, "chest:1", "chest:2"] as const, first = [2, "chest:2", "chest:3"] as const;
        expect(handsOf(from_stock, first, [3, "chest:3", "chest:2"], [4, "chest:3", "machine:1"])).toEqual({ 1: 4, 2: 4, 4: 4 });
        expect(handsOf(from_stock, first, [3, "chest:3", "chest:4"], [5, "chest:4", "chest:2"], [4, "chest:4", "machine:1"])).toEqual({ 1: 4, 2: 4, 3: 4, 4: 4 });
        expect(handsOf(from_stock, first, [3, "chest:3", "chest:4"], [5, "chest:4", "chest:5"], [6, "chest:5", "chest:2"], [4, "chest:5", "machine:1"]))
            .toEqual({ 1: 4, 2: 4, 3: 4, 4: 4, 5: 4 });
    });

    it("brings into the ring what leaves it, with two stocks and with two inserters into the machine", () => {
        const ring = [[2, "chest:2", "chest:3"], [3, "chest:3", "chest:2"], [4, "chest:3", "machine:1"]] as const;
        expect(handsOf([1, "chest:1", "chest:2"], [11, "chest:11", "chest:2"], ...ring)).toEqual({ 1: 2, 2: 4, 4: 4, 11: 2 });
        expect(handsOf([1, "chest:1", "chest:2"], ...ring, [5, "chest:2", "machine:1"])).toEqual({ 1: 4, 2: 2, 4: 2, 5: 2 });
        // a stock into each chest: 1 hand from chest 2 to chest 3 and 1 back, both of new plates
        expect(handsOf([1, "chest:1", "chest:2"], [11, "chest:11", "chest:3"], ...ring, [5, "chest:2", "machine:1"])).toEqual({ 1: 2, 2: 1, 3: 1, 4: 2, 5: 2, 11: 2 });
    });

    it.each([["nothing", { item: "iron-plate", request_count: 0 }, undefined], ["another item", { item: "copper-plate", request_count: 100 }, undefined],
        ["plates", { item: "iron-plate", request_count: 100 }, 4]])("follows an inserter through a splitter only for what it brings: %s", (_, joined, hands) => {
        const config = gearsThroughRing([[1, "belt:1", "chest:2"], [2, "chest:2", "chest:3"], [3, "chest:3", "chest:2"], [4, "chest:3", "machine:1"]], joined);
        const { transfers } = madeBalanceAt(config, fraction(2)).balance;
        expect(Object.fromEntries(transfers.map(it => [it.entity, it.total.toDecimal()])))
            .toEqual({ "inserter:90": 2, "inserter:1": 4, "inserter:2": 4, "inserter:4": 4, ...(hands && { "inserter:5": hands }) });
    });

    it("gets the plates of a pickup behind a splitter whatever the order of the inserters", () => {
        // inserters 1 and 6 take from belt 1, and only inserter 1 gets the plates of belt 2 too
        const first = [1, "belt:1", "chest:2"] as const, second = [6, "belt:1", "chest:2"] as const;
        const ring = [[2, "chest:2", "chest:3"], [3, "chest:3", "belt:1"], [7, "belt:1", "machine:1"]] as const;
        const handsWithPlates = (...arms: Parameters<typeof gearsThroughRing>[0]) => Object.fromEntries(validateConfig(gearsThroughRing(arms, { item: "iron-plate", request_count: 100 }))
            .transfer_plan.entities.map(it => [it.entity_number, it.item_transfers[0].numerator / it.item_transfers[0].denominator]));
        for (const pickups of [[first, second], [second, first]]) {
            expect(handsWithPlates(...pickups, ...ring, [4, "chest:3", "machine:1"], [8, "chest:1", "chest:3"])).toEqual({ 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 7: 2, 8: 2, 90: 2 });
            // the plates of belt 2 are the only new ones, and the machine takes from belt 1 alone (Check refuses it, as a
            // generation does: without inserter 5, which is outside supply, inserter 3 only passes plates around the ring)
            expect(Object.fromEntries(madeBalanceAt(gearsThroughRing([...pickups, ...ring], { item: "iron-plate", request_count: 100 }), fraction(2)).balance.transfers
                .map(it => [Number(it.entity.split(":")[1]), it.total.toDecimal()]))).toEqual({ 1: 4, 2: 4, 3: 4, 5: 4, 7: 4, 90: 2 });
        }
    });

    it("keeps the rules of a build without a ring for an inserter that carries nothing and for a chest that nothing fills", () => {
        const idle = [[1, "chest:1", "chest:2"], [2, "chest:2", "chest:3"], [4, "chest:3", "machine:1"], [5, "chest:11", "chest:2"]] as const;
        const unfilled = [[1, "chest:1", "chest:2"], [2, "chest:3", "chest:2"], [5, "chest:2", "machine:1"]] as const;
        const handsWith = (is_idle: boolean, ...arms: Parameters<typeof gearsThroughRing>[0]) =>
            Object.fromEntries(madeBalanceAt(gearsThroughRing(arms, undefined, is_idle), fraction(2)).balance.transfers.map(it => [it.entity, it.total.toDecimal()]));
        // inserter 5 keeps its even share, though chest 11 gives nothing. Inserter 3 makes a ring of chests 2 and 3
        expect(handsWith(true, ...idle)).toEqual({ "inserter:90": 2, "inserter:1": 2, "inserter:2": 4, "inserter:4": 4 });
        expect(handsWith(true, ...idle, [3, "chest:3", "chest:2"])).toEqual(handsWith(true, ...idle));
        // chest 3 counts as supplied. Inserters 3 and 4 make a ring of chests 3 and 4 that nothing else fills
        expect(handsWith(false, ...unfilled)).toEqual({ "inserter:90": 2, "inserter:1": 2, "inserter:2": 2, "inserter:5": 4 });
        expect(handsWith(false, ...unfilled, [3, "chest:4", "chest:3"], [4, "chest:3", "chest:4"])).toEqual({ ...handsWith(false, ...unfilled), "inserter:3": 2 });
    });

    it("gets the plates of a stock chest of the ring", () => {
        // inserter 3 brings plates back into chest 1, which stocks them
        const from_stock = [[1, "chest:1", "belt:1"], [2, "belt:1", "chest:2"], [4, "chest:2", "machine:1"]] as const;
        expect(handsOf(...from_stock)).toEqual({ 1: 4, 2: 4, 4: 4 });
        expect(handsOf(...from_stock, [3, "chest:2", "chest:1"])).toEqual({ 1: 4, 2: 4, 4: 4 });
        // by way of chest 3 too, which gets no plates then
        expect(handsOf(...from_stock, [3, "chest:2", "chest:3"], [5, "chest:3", "chest:1"])).toEqual({ 1: 4, 2: 4, 4: 4 });
    });

    it("is refused by Check where the build does not need an inserter onto a belt of it, also through a splitter", () => {
        // chest 1 stocks chest 2, where the machine takes its plates
        expect(() => validateConfig(gearsThroughRing([[1, "belt:1", "chest:2"], [2, "chest:2", "belt:1"], [4, "chest:2", "machine:1"], [8, "chest:1", "chest:2"]])))
            .toThrow("Inserter 2 passes iron-plate around a ring, and the clock generator cannot clock it there.");
        // inserter 5 puts plates of chest 2 onto belt 2, and they come back to chest 2 by way of inserter 1
        const from_ring = { item: "iron-plate", request_count: 100, from: "chest:2" };
        expect(() => validateConfig(gearsThroughRing([[1, "belt:1", "chest:2"], [4, "chest:2", "machine:1"]], from_ring)))
            .toThrow("Inserter 5 passes iron-plate around a ring, and the clock generator cannot clock it there.");
        expect(() => validateConfig(gearsThroughRing([[1, "belt:1", "chest:2"], [3, "chest:2", "belt:1"], [7, "belt:1", "machine:1"]], from_ring)))
            .toThrow("Inserter 3 passes iron-plate around a ring, and the clock generator cannot clock it there.");
    });

    it("is passed once where nothing outside it fills it", () => {
        expect(handsOf([2, "chest:2", "chest:3"], [3, "chest:3", "chest:2"], [4, "chest:3", "machine:1"])).toEqual({ 2: 4, 4: 4 });
        // chest 1 stocks plates of its own, and belt 1 has them from outside the build
        expect(handsOf([2, "chest:1", "chest:3"], [3, "chest:3", "chest:1"], [4, "chest:3", "machine:1"])).toEqual({ 2: 4, 4: 4 });
        expect(handsOf([1, "belt:1", "chest:2"], [2, "chest:2", "belt:1"], [4, "belt:1", "machine:1"])).toEqual({ 4: 4 });
        expect(handsOf([1, "belt:1", "chest:2"], [2, "chest:2", "belt:1"], [4, "chest:2", "machine:1"])).toEqual({ 1: 4, 4: 4 });
    });

    it("is refused by Check where an inserter only passes plates around it", () => {
        for (const from of ["belt:1", "chest:2"]) {
            expect(() => validateConfig(gearsThroughRing([[1, "belt:1", "chest:2"], [2, "chest:2", "belt:1"], [4, from, "machine:1"]])))
                .toThrow("Inserter 2 passes iron-plate around a ring, and the clock generator cannot clock it there. Remove an inserter of that ring or let one drop into another place.");
        }
    });

    it("is planned by Check: a ring of three chests that the main way does not pass", () => {
        const file = path.join(__dirname, "../../../../clock-generator-core/crates/core/tests/fixtures/ring-of-three-chests.json");
        const { transfer_plan } = validateConfig(parseConfigFromObject({ format: 2, ...JSON.parse(fs.readFileSync(file, "utf8")) }));
        const hands = Object.fromEntries(transfer_plan.entities.map(it => [it.entity_id, it.item_transfers.map(({ numerator, denominator }) => numerator / denominator)]));
        // of 2 hands of plates that leave at chest 12, half come from the recycler into chest 11 and half through chest 10,
        // which the recycler and chest 5 fill; inserter 25 only brings back what chest 10 gave
        expect(hands).toMatchObject({ "inserter:26": [2], "inserter:24": [2], "inserter:21": [1], "inserter:23": [1], "inserter:22": [0.5] });
        expect(hands).not.toHaveProperty("inserter:25");
    });
});

describe("a loop of machines that uses up everything it makes", () => {
    // agricultural science: the two pentapod egg machines feed each other an egg a craft; set to give back 1 egg a craft,
    // as no recipe of the game gives back exactly what it takes
    it("is the named check: no amount of crafting meets the target", async () => {
        const config = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250) as Config;
        const registry = createEntityRegistryFromConfig(config);
        const { facts } = balanceBuildOf(config);
        const eggs: PlannerFacts = {
            ...facts,
            nodes: facts.nodes.map(node => node.kind === "machine" && node.production.recipe_or_resource === "pentapod-egg"
                ? { ...node, yield: { ...node.yield, results: node.yield.results.map(result => ({ ...result, expected_per_craft: 1, per_craft: { numerator: 1, denominator: 1 } })) } } as MachineNode
                : node),
        };
        const science = registry.getAll().filter(Entity.isMachine).find(it => sameItem(it.output.item_name, itemRef("agricultural-science-pack")))!;
        const takers = outputPathOf(science, registry).feeders.map(it => ({ entity: it.entity_id.id, hand: 16 }));
        const seed = { counts: "made", item: itemRef("agricultural-science-pack"), outputs: [{ machine: science.entity_id.id, takers, feeders: [] }],
            swings: fraction(1), hand: 16, idle_fillers: new Map() } as const;
        expect(() => balanceOf(facts, plannerGraphOf(facts), seed)).not.toThrow();
        expect(() => balanceOf(eggs, plannerGraphOf(eggs), seed)).toThrow(loopUsesAll("machine:4"));
    });
});

/** A sample's config as written, to make a fixture from */
const rawOf = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

/**
 * Inserters that carry nothing: no filter, and their sink takes none of what their source gives. They have no edge of the
 * graph, yet the plan has always counted them: a container's fillers share what is taken from it among all of them, and
 * an inserter with no filter that takes the target out of its machine is one of its output inserters, with its own hand.
 * The figures are the demand walk's, which the balance replaced.
 */
describe("the balance with inserters that carry nothing", () => {
    const FIXTURES = {
        // stone bricks direct insert, and an inserter from the furnace into a buffer chest that takes only stone
        stone_bricks_and_an_empty_taker: () => {
            const it = rawOf(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
            it.chests = [{ type: "buffer-chest", id: 1, storage_size: 10, item_filter: { name: "stone", quality: "normal" } }];
            it.inserters.push({ source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16 });
            return it;
        },
        // the steel wagon, and an inserter into its cargo wagon from a belt of copper plate, which the wagon takes none of
        steel_wagon_and_an_empty_filler: () => {
            const it = rawOf(config_paths.STEEL_PLATE_26_WAGON_CHEST);
            it.belts.push({ id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] });
            it.inserters.push({ id: 6, source: { type: "belt", id: 2 }, sink: { type: "chest", id: 2 }, prototype: "stack-inserter", quality: "legendary", stack_size: 16 });
            return it;
        },
    };

    const planOf = async (raw: unknown, fractional: boolean) => {
        const config = await parseConfig(JSON.stringify(raw)) as Config;
        try {
            const validation = validateConfig(config, fractional ? { fractional_swings: true } : {});
            return {
                lcm: validation.used_lcm,
                window_cycle_ticks: validation.window_cycle_ticks,
                transfers: validation.transfer_plan.entities.map(entity =>
                    `${entity.entity_id} ${entity.item_transfers.map(it => `${it.item_name.name} ${it.numerator}/${it.denominator}`).join(", ")}`),
            };
        } catch (error) {
            return { refused: (error as Error).message };
        }
    };

    it("an empty output inserter takes its share of the output swings, in its own hand", async () => {
        expect(await planOf(FIXTURES.stone_bricks_and_an_empty_taker(), false)).toEqual({
            lcm: 1, window_cycle_ticks: 144, transfers: ["inserter:1 stone-brick 3/1", "inserter:2 stone-brick 3/1", "drill:1 stone 8/1"],
        });
        expect(await planOf(FIXTURES.stone_bricks_and_an_empty_taker(), true)).toEqual({
            lcm: 16, window_cycle_ticks: 2448, transfers: ["inserter:1 stone-brick 51/16", "inserter:2 stone-brick 51/16", "drill:1 stone 17/2"],
        });
    });

    it("keeps the native refusal for an active belt pickup into the wagon", async () => {
        const moving = FIXTURES.steel_wagon_and_an_empty_filler();
        moving.belts.find((belt: { id: number }) => belt.id === 2).lanes[0].ingredient = itemRef("iron-ore");
        expect((await planOf(moving, false)).refused).toContain("Inserter 6 takes from Belt 2 and drops into Cargo wagon 2.");
        const parsed = await parseConfig(JSON.stringify(moving));
        expect(() => corePrepare(parsed, false)).toThrow("inserter:6: a belt pickup into neither a machine nor a buffer chest");
    });

    it("an empty filler of a container counts among its fillers", async () => {
        const plan = await planOf(FIXTURES.steel_wagon_and_an_empty_filler(), false);
        expect(plan).toMatchObject({
            lcm: 18,
            transfers: ["inserter:3 steel-plate 38/1", "inserter:2 steel-plate 38/1", "inserter:1 iron-plate 95/2",
                "inserter:4 iron-plate 95/6", "inserter:5 iron-ore 95/9"],
        });
        expect((plan as { window_cycle_ticks: number }).window_cycle_ticks).toBeCloseTo(25255.384615384617, 6);
        expect(await planOf(FIXTURES.steel_wagon_and_an_empty_filler(), true)).toEqual({
            refused: "Cannot satisfy fractional swing constraint: part 1 of the period requires 47 swings, but maximum allowed is 4 due to insertion limits. "
                + "Total swings: 765 in 16 parts.",
        });
    });
});

/**
 * The machine rows are solved loop by loop, the consumers first, where the demand walk eliminated all of them at once. In
 * exact fractions the two are the same; where the walk's elimination grew past what a fraction holds (machine:4 and
 * machine:5 of the circuit export build listed in the other order) it was rounded, and the balance is not.
 */
describe("the balance's machine rows, solved loop by loop", () => {
    /** The transfers of a sample's config with its machines in reverse order, by entity, at so many output swings */
    const transfersAt = async (file: string, swings: Fraction, reversed: boolean): Promise<Map<string, Fraction>> => {
        const raw = rawOf(file);
        if (reversed) raw.machines.reverse();
        const { balance } = madeBalanceAt(await parseConfig(JSON.stringify(raw)) as Config, swings);
        return new Map(balance.transfers.map(it => [it.entity, it.total]));
    };

    it("are exact on the circuit export build in either order of its machines, where the demand walk's were rounded", async () => {
        const reversed = await transfersAt(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT, fraction(97, 13), true);
        const listed = await transfersAt(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT, fraction(97, 13), false);
        // the walk gave 184996821348687/9740259739640 in the reversed order
        expect(reversed.get("inserter:6")!.toString()).toBe("2716/143");
        expect([...reversed].map(([entity, total]) => `${entity} ${total}`).sort())
            .toEqual([...listed].map(([entity, total]) => `${entity} ${total}`).sort());
    });
});

describe("the ratios of a plan", () => {
    /** The window cycle of the plan in the core, and the cycles it holds by the plan in TypeScript, at the same output swings */
    const plannedBy = (config: Config) => {
        const { used_lcm, window_cycle_ticks, output_swings_per_cycle } = validateConfig(config);
        return { used_lcm, window_cycle_ticks, cycles: windowCycleCyclesOf(madeBalanceAt(config, fraction(output_swings_per_cycle)).balance.transfers) };
    };

    it.each((["car", "buffer-chest"] as const).flatMap(buffer => [
        { buffer, hands: [12], cycles: 3 }, { buffer, hands: [12, 12], cycles: 3 }, { buffer, hands: [16, 12], cycles: 3 }, { buffer, hands: [16], cycles: 1 },
    ]))("stay exact between hands of $hands into a $buffer and a hand of 16 out of it", ({ buffer, hands, cycles }) => {
        expect(plannedBy(gearsThroughBuffer(buffer, hands))).toEqual({ used_lcm: cycles, window_cycle_ticks: 960 * cycles, cycles });
    });

    it("stay exact between an export belt's rate and a cycle that is no whole number of ticks", async () => {
        const raw = rawOf(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
        raw.setpoint.items_per_second = 70;
        // a cycle of 768/7 ticks
        expect(plannedBy(await parseConfig(JSON.stringify(raw)) as Config)).toEqual({ used_lcm: 385, window_cycle_ticks: 42_240, cycles: 385 });
    });

    it("stay exact between what the crafts make and the output hand, with fractional swings", () => {
        // 16 crafts at +6% are 53/50 hands of 16
        expect(validateConfig(gearsThroughBuffer("car", [16], 6), { fractional_swings: true })).toMatchObject({ used_lcm: 50, window_cycle_ticks: 50_880 });
    });
});
