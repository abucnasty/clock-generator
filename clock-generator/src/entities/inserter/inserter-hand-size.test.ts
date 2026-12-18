import { askPartsOfConfig, type PartHand, type PartStep } from "../../../tests/core/core-part";
import { InserterPhase } from "../../../tests/state/phase-codes";
import { createEntityRegistryFromConfig } from "../../crafting/sequence/config-registry";
import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config/schema";
import { loadConfigFromFile } from "../../config/loader";
import { FactorioDataService } from "../../data";
import { itemRef } from "../../data/item-ref";
import { Entity } from "../entity";
import { EntityId } from "../entity-id";
import { handSizeFor } from "./inserter";

beforeAll(() => {
    FactorioDataService.findRecipeOrThrow("iron-gear-wheel");
});

describe("handSizeFor", () => {
    /**
     * The first inserter of the rocket fuel sample that does what is asked, found by what it connects and carries rather
     * than by its id, which changes whenever the build is exported again.
     */
    const inserterThat = async (what: { source: "machine" | "belt", sink: "machine" | "belt", carries: string }) => {
        const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        const registry = createEntityRegistryFromConfig(config);
        const inserter = registry.getAll().filter(Entity.isInserter).find(it =>
            it.source.entity_id.type === what.source
            && it.sink.entity_id.type === what.sink
            && it.filtered_items.has(itemRef(what.carries))
        );
        if (!inserter) {
            throw new Error(`The sample has no inserter from a ${what.source} to a ${what.sink} that carries ${what.carries}`);
        }
        return inserter;
    };

    it("is limited by what the item stacks to, and unloads early on a belt rather than leave a partial stack", async () => {
        // the seed inserter drops jellynut-seed (stacks to 10) on a belt lane that stacks to 4: 8 items, not 4, 4 and 2
        const seed_inserter = await inserterThat({ source: "machine", sink: "belt", carries: "jellynut-seed" });
        expect(seed_inserter.metadata.stack_size).toBe(16);
        expect(handSizeFor(seed_inserter, { name: "jellynut-seed", quality: "normal" })).toBe(8);
    });

    it("is the inserter's stack size for an item that stacks to more, dropped on a machine", async () => {
        // jelly (stacks to 100) goes from one machine to another
        const machine_inserter = await inserterThat({ source: "machine", sink: "machine", carries: "jelly" });
        expect(handSizeFor(machine_inserter, { name: "jelly", quality: "normal" })).toBe(16);
    });

    it("falls back to the inserter's stack size for an item it does not carry", async () => {
        const machine_inserter = await inserterThat({ source: "machine", sink: "machine", carries: "jelly" });
        expect(handSizeFor(machine_inserter, { name: "something-else", quality: "normal" })).toBe(16);
    });
});

describe("handSizeFor with a stack size set on the inserter", () => {
    type Sink = { type: "belt", lane_stack_size: number } | { type: "chest" } | { type: "machine", recipe: string };

    /** The hand of an inserter taking `item` off a machine that makes it and dropping it on the sink */
    const handSize = (recipe: string, name: string, sink: Sink, stack_size: number): number => {
        const item = itemRef(name);
        const sink_config = sink.type === "machine" ? { type: "machine", id: 2 } : { type: sink.type, id: 1 };
        const config = {
            setpoint: { item, items_per_second: 1, copies: 1 },
            machines: [
                { id: 1, recipe: { name: recipe, quality: 'normal' as const }, productivity: 0, crafting_speed: 1 },
                ...(sink.type === "machine" ? [{ id: 2, recipe: sink.recipe, productivity: 0, crafting_speed: 1 }] : []),
            ],
            inserters: [{ id: 1, source: { type: "machine", id: 1 }, sink: sink_config, stack_size, filters: [item] }],
            belts: sink.type === "belt"
                ? [{ id: 1, type: "transport-belt", lanes: [{ ingredient: item, stack_size: sink.lane_stack_size }, { ingredient: item, stack_size: sink.lane_stack_size }] }]
                : [],
            chests: sink.type === "chest" ? [{ type: "buffer-chest", id: 1, storage_size: 100, item_filter: item }] : [],
        } as unknown as Config;
        const registry = createEntityRegistryFromConfig(config);
        const inserter = registry.getEntityByIdOrThrow(EntityId.forInserter(1));
        if (!Entity.isInserter(inserter)) {
            throw new Error("not an inserter");
        }
        return handSizeFor(inserter, item);
    };

    // jellynut-processing makes jellynut-seed, which stacks to 10
    const seed = (sink: Sink, stack_size: number) => handSize("jellynut-processing", "jellynut-seed", sink, stack_size);

    describe("dropping on a belt", () => {
        const lane_of_4 = { type: "belt", lane_stack_size: 4 } as const;

        it("unloads early at the largest whole number of belt stacks the item stack allows", () => {
            // 10 would drop 4, 4 and 2
            expect(seed(lane_of_4, 16)).toBe(8);
        });

        it("honors a stack size set on the inserter, rounded down to whole belt stacks", () => {
            expect(seed(lane_of_4, 8)).toBe(8);
            expect(seed(lane_of_4, 6)).toBe(4);
            expect(seed(lane_of_4, 5)).toBe(4);
        });

        it("keeps a hand smaller than a belt stack, since there is no whole stack to unload at", () => {
            expect(seed(lane_of_4, 3)).toBe(3);
            expect(seed(lane_of_4, 1)).toBe(1);
        });

        it("is not rounded when the item stack is a whole number of belt stacks", () => {
            expect(seed({ type: "belt", lane_stack_size: 2 }, 16)).toBe(10);
            expect(seed({ type: "belt", lane_stack_size: 1 }, 16)).toBe(10);
        });

        it("is limited by the inserter's stack size when the item stacks to much more", () => {
            // iron gear wheels stack to 100
            expect(handSize("iron-gear-wheel", "iron-gear-wheel", lane_of_4, 16)).toBe(16);
            expect(handSize("iron-gear-wheel", "iron-gear-wheel", { type: "belt", lane_stack_size: 3 }, 16)).toBe(15);
            expect(handSize("iron-gear-wheel", "iron-gear-wheel", lane_of_4, 6)).toBe(4);
        });
    });

    describe("dropping in a chest", () => {
        it("fills the whole item stack before dropping, with no belt stacks to unload at", () => {
            // a full stack of 10 seeds, which takes a whole slot of the chest
            expect(seed({ type: "chest" }, 16)).toBe(10);
        });

        it("honors a stack size set on the inserter when the item stack is not reached first", () => {
            expect(seed({ type: "chest" }, 6)).toBe(6);
            expect(seed({ type: "chest" }, 1)).toBe(1);
        });

        it("is the item stack when the inserter's stack size is the same or more", () => {
            expect(seed({ type: "chest" }, 10)).toBe(10);
            expect(seed({ type: "chest" }, 12)).toBe(10);
        });
    });

    describe("dropping in a machine", () => {
        it("is limited by the item stack and the stack size of the inserter, with no belt stacks to unload at", () => {
            // artificial jellynut soil takes seeds; transport belts take gear wheels
            const soil = { type: "machine", recipe: "artificial-jellynut-soil" } as const;
            expect(seed(soil, 16)).toBe(10);
            expect(seed(soil, 6)).toBe(6);
            expect(handSize("iron-gear-wheel", "iron-gear-wheel", { type: "machine", recipe: "transport-belt" }, 16)).toBe(16);
        });
    });
});

describe("an inserter in the simulation takes the hand size it is limited to", () => {
    /** Items in the hand of an inserter taking seeds off a machine when it starts to swing to the sink */
    const heldWhenSwinging = (sink: "belt" | "chest", stack_size: number): number | undefined => {
        const config = {
            setpoint: { item: { name: "jellynut-seed", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "jellynut-processing", quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
            inserters: [{ id: 1, source: { type: "machine", id: 1 }, sink: { type: sink, id: 1 }, stack_size, filters: [{ name: "jellynut-seed", quality: "normal" }] }],
            belts: sink === "belt" ? [{ id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "jellynut-seed", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "jellynut-seed", quality: "normal" }, stack_size: 4 }] }] : [],
            chests: sink === "chest" ? [{ type: "buffer-chest", id: 1, storage_size: 100, item_filter: { name: "jellynut-seed", quality: "normal" } }] : [],
        } as unknown as Config;
        const steps: PartStep[] = [{set: {machine: "machine:1", item: { name: "jellynut-seed", quality: "normal" }, quantity: 30}}];
        for (let tick = 1; tick <= 300; tick++) steps.push({probe_tick: {tick, machines: false}}, {hand: {inserter: "inserter:1", phase: true}});
        const hands = askPartsOfConfig(config, steps).answers.filter((_, i) => i > 0 && i % 2 === 0) as PartHand[];
        return hands.find(hand => hand.phase === InserterPhase.SWING)?.quantity;
    };

    it("unloads early with 8 seeds before a belt lane of 4 rather than wait for 10", () => {
        expect(heldWhenSwinging("belt", 16)).toBe(8);
    });

    it("fills a stack of 10 seeds before dropping them in a chest", () => {
        expect(heldWhenSwinging("chest", 16)).toBe(10);
    });

    it("honors a smaller stack size set on the inserter", () => {
        expect(heldWhenSwinging("chest", 6)).toBe(6);
        expect(heldWhenSwinging("belt", 6)).toBe(4);
    });
});
