import { describe, it, expect } from "vitest";
import Fraction, { fraction } from "../../../data-types/fraction";
import { parseConfigFromObject } from "../../../config/config-browser";
import type { Config } from "../../../config/schema";
import { Entity, EntityId, Machine } from "../../../entities";
import { EntityTransferCountMap, outputInsertersOf } from "./swing-counts";
import { madeTargetBalance, transfersOfBalance } from "./cycle-transfers";
import { loadConfigFromFile } from "../../../config/loader";
import { config_paths } from "../../../config/config-paths";
import { itemLabel, itemRef, sameItem } from "../../../data/item-ref";
import { createEntityRegistryFromConfig } from "../config-registry";

/** The transfers of a cycle of `swings` output hands of 16 of each machine making `item` */
function transfersOf(config: Config, item: string, swings: Fraction, cycle_ticks?: Fraction): EntityTransferCountMap {
    const registry = createEntityRegistryFromConfig(config);
    const machines = registry.getAll().filter(Entity.isMachine).filter(it => sameItem(it.output.item_name, itemRef(item)));
    return transfersOfBalance(madeTargetBalance(machines, registry, config, swings, 16, cycle_ticks), registry);
}

function swingsFor(map: EntityTransferCountMap, inserter_id: number): number {
    const id = EntityId.forInserter(inserter_id).id;
    return Array.from(map.values()).find(it => it.entity.entity_id.id === id)!.total_transfer_count.toDecimal();
}

describe("the transfers of a cycle", () => {
    // belt -> [1] cable machine -> [2], [3] -> circuit machine -> [5] belt; belt -> [4] circuit machine
    const config = {
        setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 10, copies: 1 },
        machines: [
            { id: 1, recipe: { name: "copper-cable", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, prototype: "electromagnetic-plant" },
            { id: 2, recipe: { name: "electronic-circuit", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, prototype: "electromagnetic-plant" },
        ],
        belts: [
            { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }] },
            { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "electronic-circuit", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "electronic-circuit", quality: "normal" }, stack_size: 4 }] },
        ],
        inserters: [
            { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, filters: [{ name: "copper-plate", quality: "normal" }] },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 16, filters: [{ name: "copper-cable", quality: "normal" }] },
            { id: 3, source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 16, filters: [{ name: "copper-cable", quality: "normal" }] },
            { id: 4, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 16, filters: [{ name: "iron-plate", quality: "normal" }] },
            { id: 5, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 2 }, stack_size: 16, filters: [{ name: "electronic-circuit", quality: "normal" }] },
        ],
    };

    it("feeds a machine for every inserter path that pulls from it", () => {
        const swings = transfersOf(parseConfigFromObject(config), "electronic-circuit", fraction(1));

        // 16 circuits need 48 cable, split over two inserters, made from 24 copper plates
        expect(swingsFor(swings, 5)).toBe(1);
        expect(swingsFor(swings, 2)).toBe(1.5);
        expect(swingsFor(swings, 3)).toBe(1.5);
        expect(swingsFor(swings, 4)).toBe(1);
        expect(swingsFor(swings, 1)).toBe(1.5);
    });
});

describe("the transfers of a cycle through belts", () => {
    // belt 1 -> [1] cable machine -> [2] belt 2 -> [3] circuit machine -> [5] belt 3; belt 1 -> [4] circuit machine
    const configWithCableBelt = (cable_belt: object) => ({
        setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 10, copies: 1 },
        machines: [
            { id: 1, recipe: { name: "copper-cable", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, prototype: "electromagnetic-plant" },
            { id: 2, recipe: { name: "electronic-circuit", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, prototype: "electromagnetic-plant" },
        ],
        belts: [
            { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }] },
            { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }], ...cable_belt },
            { id: 3, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "electronic-circuit", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "electronic-circuit", quality: "normal" }, stack_size: 4 }] },
        ],
        inserters: [
            { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, filters: [{ name: "copper-plate", quality: "normal" }] },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 16, filters: [{ name: "copper-cable", quality: "normal" }] },
            { id: 3, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 2 }, stack_size: 16, filters: [{ name: "copper-cable", quality: "normal" }] },
            { id: 4, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 16, filters: [{ name: "iron-plate", quality: "normal" }] },
            { id: 5, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 3 }, stack_size: 16, filters: [{ name: "electronic-circuit", quality: "normal" }] },
        ],
    });

    const swingsForConfig = (config: unknown, cycle_ticks?: Fraction) =>
        transfersOf(parseConfigFromObject(config), "electronic-circuit", fraction(1), cycle_ticks);

    it("plans the inserters filling a belt for what is taken off it", () => {
        const swings = swingsForConfig(configWithCableBelt({}), fraction(64));

        // 16 circuits need 48 cable off belt 2, made from 24 copper plates
        expect(swingsFor(swings, 3)).toBe(3);
        expect(swingsFor(swings, 2)).toBe(3);
        expect(swingsFor(swings, 1)).toBe(1.5);
    });

    it("adds the consumption of an export belt lane on top", () => {
        // 30 cable/s over a 64 tick cycle is 32 more cable, from 16 more copper plates
        const swings = swingsForConfig(configWithCableBelt({
            strategy: "export",
            lanes: [{ ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4, consumption_per_second: 30 }, { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4 }],
        }), fraction(64));

        expect(swingsFor(swings, 3)).toBe(3);
        expect(swingsFor(swings, 2)).toBe(5);
        expect(swingsFor(swings, 1)).toBe(2.5);
    });
});

// Two nutrient biochambers [1], [2] each feed a pentapod egg biochamber [3], [4] through two inserters. The egg
// biochambers give each other the egg a craft starts from (inserters 5 and 8) and send the rest to the science
// biochamber [5] (inserters 9 and 10). Nothing fills a fuel slot alone: nutrients come with the ingredients.
describe("a build where two machines feed each other", async () => {
    // 7 hands of science a cycle: 112 packs from 44.8 crafts at +150% productivity
    const swings = transfersOf(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250), "agricultural-science-pack", fraction(7));
    const transfers = (inserter_id: number) => Object.fromEntries(
        Array.from(swings.values()).find(it => it.entity.entity_id.id === EntityId.forInserter(inserter_id).id)!
            .item_transfers.map(it => [itemLabel(it.item_name), it.transfer_count.toString()]));

    it("splits the eggs of each egg machine between the science machine and the other egg machine", () => {
        // 44.8 eggs, half from each egg machine: 22.4 eggs are 7/5 of a hand
        expect(transfers(9)).toEqual({ "pentapod-egg": "7/5" });
        expect(transfers(10)).toEqual({ "pentapod-egg": "7/5" });
        // a craft makes 3.5 eggs and uses 1 of the other machine's: 22.4 / 2.5 = 8.96 crafts, 14/25 of a hand
        expect(transfers(5)).toEqual({ "pentapod-egg": "14/25" });
        expect(transfers(8)).toEqual({ "pentapod-egg": "14/25" });
    });

    it("rounds the fuel an inserter brings with its ingredient up to the fractions of a hand the ingredient comes in", () => {
        // 8.96 crafts take 268.8 nutrients, 42/5 of a hand on each of two inserters, and burn 5.8 more: 1/5 of a hand each
        expect(transfers(3)).toEqual({ nutrients: "43/5" });
        expect(transfers(6)).toEqual({ nutrients: "43/5" });
    });

    it("adds fuel as its own item to an inserter that takes it from another lane of its belt", () => {
        // 44.8 bioflux are 14/5 of a hand; the 7 nutrients the science machine burns are rounded up to 3/5
        expect(transfers(11)).toEqual({ bioflux: "14/5", nutrients: "3/5" });
    });

    it("has the nutrient machines make the fuel of the egg machines too", () => {
        // 2 x 43/5 hands are 275.2 nutrients, 100 per craft from 5 bioflux: 13.76 bioflux, rounded up from 21/25 of a hand
        expect(transfers(1)).toEqual({ bioflux: "22/25", nutrients: "2/25" });
    });
});

describe("an item needed at two levels of a chain", () => {
    it("is planned for each machine by what that machine uses", async () => {
        // the inserter machine takes 1 plate an inserter from two furnaces; the gear machine takes its own plates from two others
        const config = await loadConfigFromFile(config_paths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK);
        const inserter_machine = createEntityRegistryFromConfig(config).getAll().filter(Entity.isMachine).find(it => sameItem(it.output.item_name, itemRef("inserter")))!;
        const swings = transfersOf(config, "inserter", fraction(5));
        const plates_into_inserter_machine = Array.from(swings.values())
            .filter(it => Entity.isInserter(it.entity) && it.entity.sink.entity_id.id === inserter_machine.entity_id.id)
            .filter(it => it.item_transfers.some(transfer => sameItem(transfer.item_name, itemRef("iron-plate"))))
            .map(it => it.total_transfer_count.toString());
        // 80 inserters take 80 plates: 5 hands over two inserters
        expect(plates_into_inserter_machine).toEqual(["5/2", "5/2"]);
    });
});

// Two iron bacteria cultivation biochambers [1], [2]. Each has two inserters to a chest (1 and 3, 4 and 6) and one
// to the other biochamber (8 and 7), which brings the bacteria its crafts start from.
describe("output machines with several inserters taking from them", async () => {
    const config = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
    const registry = createEntityRegistryFromConfig(config);
    const machines = registry.getAll().filter(Entity.isMachine);
    const ids = (machine: Machine) => outputInsertersOf(machine, registry).map(it => it.entity_id.number).sort((a, b) => a - b);
    // 3 hands of bacteria a machine a cycle
    const swings = transfersOfBalance(madeTargetBalance(machines, registry, config, fraction(3), 16), registry);
    const transfers = (inserter_id: number) => Object.fromEntries(
        Array.from(swings.values()).find(it => it.entity.entity_id.id === EntityId.forInserter(inserter_id).id)!
            .item_transfers.map(it => [itemLabel(it.item_name), it.transfer_count.toString()]));

    it("counts the inserters that take the product out of the build, not the one that hands it to another machine", () => {
        expect(ids(machines.find(it => it.entity_id.id === "machine:1")!)).toEqual([1, 3]);
        expect(ids(machines.find(it => it.entity_id.id === "machine:2")!)).toEqual([4, 6]);
    });

    it("splits the output swings of a machine among them", () => {
        for (const id of [1, 3, 4, 6]) {
            expect(transfers(id)).toEqual({ "iron-bacteria": "3/2" });
        }
    });

    it("gives the inserter to the other machine what that machine crafts from", () => {
        // a craft makes 10 from 1: 48 out and 5.33 to the other machine are 5.33 crafts, a third of a hand
        expect(transfers(7)).toEqual({ "iron-bacteria": "1/3" });
        expect(transfers(8)).toEqual({ "iron-bacteria": "1/3" });
    });
});

describe("EntityTransferCountMap.divide", () => {
    it("divides the hands a machine needs along with the hands planned", () => {
        const config = {
            setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 10, copies: 1 },
            machines: [{ id: 1, recipe: { name: "electronic-circuit", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, prototype: "electromagnetic-plant" }],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }] }],
            inserters: [{ id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16 }],
        };
        const inserter = Array.from(createEntityRegistryFromConfig(parseConfigFromObject(config)).getAll()).find(Entity.isInserter)!;
        const map = EntityTransferCountMap.fromEntries([[inserter.entity_id, {
            entity: inserter,
            item_transfers: [{ item_name: { name: "iron-plate", quality: "normal" }, transfer_count: fraction(8, 3) }],
            total_transfer_count: fraction(8, 3),
            needed_transfer_count: fraction(5, 2),
            items_per_count: 16,
        }]]);
        const divided = EntityTransferCountMap.divide(map, fraction(2)).get(inserter.entity_id)!;
        expect(divided.total_transfer_count.toDecimal()).toBeCloseTo(4 / 3, 9);
        expect(divided.needed_transfer_count!.toDecimal()).toBeCloseTo(1.25, 9);
        const without = EntityTransferCountMap.divide(EntityTransferCountMap.fromEntries([[inserter.entity_id, { ...map.get(inserter.entity_id)!, needed_transfer_count: undefined }]]), fraction(2));
        expect(without.get(inserter.entity_id)!.needed_transfer_count).toBeUndefined();
    });
});
