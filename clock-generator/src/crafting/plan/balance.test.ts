import { describe, expect, it } from "vitest";
import fs from "fs";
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
import { TargetProductionRate } from "../target-production-rate";
import { balanceBuildOf, balanceOf, loopUsesAll, windowCycleCyclesOf } from "./balance";

/** The balance of a config at so many output swings a cycle in hands of 16, with the cycle's exact ticks */
function madeBalanceAt(config: Config, swings: Fraction) {
    const registry = createEntityRegistryFromConfig(config);
    const target = TargetProductionRate.fromConfig(config.setpoint);
    const machines = registry.getAll().filter(Entity.isMachine).filter(it => sameItem(it.output.item_name, target.machine_production_rate.item));
    const ticks = fraction(16).divide(target.machine_production_rate.amount_per_tick.divide(machines.length)).multiply(swings);
    return { ticks, balance: madeTargetBalance(machines, registry, config, swings, 16, ticks.toDecimal()) };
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
            swings: fraction(1), hand: 16 } as const;
        expect(() => balanceOf(facts, plannerGraphOf(facts), seed)).not.toThrow();
        expect(() => balanceOf(eggs, plannerGraphOf(eggs), seed)).toThrow(loopUsesAll("machine:4"));
    });
});

/** A sample's config as written, to make a fixture from */
const rawOf = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

/**
 * Inserters that carry nothing: no filter, and their sink takes none of what their source gives. They have no edge of the
 * graph and do not count among a container's fillers, which share each item among those that carry it. Yet an inserter with
 * no filter that takes the target out of its machine is one of its output inserters, with its own hand.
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

    it("an empty filler of a container does not count among its fillers", async () => {
        const plan = await planOf(FIXTURES.steel_wagon_and_an_empty_filler(), false);
        expect(plan).toEqual(await planOf(rawOf(config_paths.STEEL_PLATE_26_WAGON_CHEST), false));
        expect(plan).toMatchObject({
            lcm: 6,
            transfers: ["inserter:3 steel-plate 38/1", "inserter:2 steel-plate 38/1", "inserter:1 iron-plate 95/2",
                "inserter:4 iron-plate 95/2", "inserter:5 iron-ore 95/3"],
        });
        expect(await planOf(FIXTURES.steel_wagon_and_an_empty_filler(), true))
            .toEqual(await planOf(rawOf(config_paths.STEEL_PLATE_26_WAGON_CHEST), true));
    });
});

/** Held to the same figures by the Rust plan: container_share_tests.rs */
describe("the balance of a container that several inserters fill", () => {
    /** Hands a cycle by entity at one output swing: the steel furnace takes 5/4 hands of plates, of 5/6 hands of ore */
    const handsOf = async (raw: unknown) => {
        const { balance } = madeBalanceAt(await parseConfig(JSON.stringify(raw)) as Config, fraction(1));
        return Object.fromEntries(balance.transfers.map(it => [it.entity, it.total.toString()]));
    };

    it("plans all of each item for the one inserter that carries it", async () => {
        expect(await handsOf(rawOf(config_paths.STEEL_PLATE_26_WAGON_CHEST))).toEqual({
            "inserter:3": "1", "inserter:2": "1", "inserter:1": "5/4", "inserter:4": "5/4", "inserter:5": "5/6",
        });
    });

    it("shares an item among the two inserters that carry it, not the third that brings another", async () => {
        const raw = rawOf(config_paths.STEEL_PLATE_26_WAGON_CHEST);
        raw.inserters.push(raw.inserters[3]);
        expect(await handsOf(raw)).toEqual({
            "inserter:3": "1", "inserter:2": "1", "inserter:1": "5/4", "inserter:4": "5/8", "inserter:6": "5/8", "inserter:5": "5/6",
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
