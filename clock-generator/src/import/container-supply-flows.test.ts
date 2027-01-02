import { describe, expect, it } from "vitest";
import { byKind } from "../../tests/import/by-kind";
import { at, belts, blueprintOf, DATA, encode, importOf, type Raw, type RawEntity } from "../../tests/import/layout-builds";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import { ConfigSchema } from "../config/schema";
import { assertBuildChecks } from "../crafting/plan/unclocked-run-build";
import { itemRef } from "../data/item-ref";
import { flowsDataOf, geometryDataOf, worldDataOf } from "./assemble-data";
import { decodeBlueprint } from "./decode";
import { flowsOf } from "./flows";
import { stocksItems } from "./front-end-supply";
import { geometryOf } from "./geometry";
import { worldOf, type BuildWorld } from "./world";

const EAST: Raw = { direction: 12, quality: "legendary" };
const NORTH: Raw = { direction: 8, quality: "legendary" };
const GEAR_SETPOINT = { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 };

const slotFilter = (index: number, name: string): Raw => ({ index, name, quality: "normal", comparator: "=" });
const whitelist = (name: string): Raw => ({
    use_filters: true,
    filter_mode: "whitelist",
    filters: [slotFilter(1, name)],
});
const infinityChest = (
    entity_number: number,
    x: number,
    y: number,
    filters: readonly { name: string; count?: number; mode?: string }[],
    remove_unfiltered_items = false,
): RawEntity => at(entity_number, "infinity-chest", x, y, {
    infinity_settings: {
        remove_unfiltered_items,
        filters: filters.map((row, index) => ({
            index: index + 1,
            name: row.name,
            quality: "normal",
            ...(row.count !== undefined && { count: row.count }),
            ...(row.mode !== undefined && { mode: row.mode }),
        })),
    },
});

const beltsNorth = (first: number, x: number, y0 = 3.5, count = 4): RawEntity[] =>
    Array.from({ length: count }, (_, i) => at(first + i, "turbo-transport-belt", x, y0 - i, { direction: 0 }));

function flowsFor(entities: readonly RawEntity[]) {
    const read = decodeBlueprint(encode(blueprintOf(entities)));
    if (read.kind !== "blueprint") throw new Error("not a blueprint");
    const world = worldOf(read.entities, worldDataOf(DATA));
    const kinds = byKind(read.entities);
    const geometry = geometryOf(world, kinds, geometryDataOf(DATA));
    return { world, kinds, geometry, flows: flowsOf(world, geometry, kinds, { answers: {} }, flowsDataOf(DATA)) };
}

describe("recipe finder container supply rules", () => {
    it("reads brought plates through a car with a copper filter beside free slots and passes Check", () => {
        const entities: RawEntity[] = [
            infinityChest(1, 0.5, 1.5, [{ name: "iron-plate", count: 100, mode: "at-least" }]),
            at(2, "stack-inserter", 1.5, 1.5, EAST),
            at(3, "car", 3.5, 1.5, { orientation: 0, trunk_inventory: { filters: [slotFilter(1, "copper-plate")] } }),
            at(4, "stack-inserter", 4.5, 2.5, EAST),
            ...beltsNorth(10, 5.5, 3.5, 4),
            at(5, "stack-inserter", 6.5, 1.5, EAST),
            at(6, "assembling-machine-3", 8.5, 1.5, { recipe: "iron-gear-wheel", quality: "legendary" }),
            at(7, "stack-inserter", 10.5, 1.5, EAST),
            infinityChest(8, 11.5, 1.5, [], true),
        ];
        const build = importOf(encode(blueprintOf(entities)), { setpoint: GEAR_SETPOINT });
        expect(build.unsourced_chests).toBeUndefined();
        expect(build.belts.flatMap(belt => belt.lanes.flatMap(lane => lane.ingredient ? [lane.ingredient.name] : [])))
            .toEqual(["iron-plate"]);
        const config = ConfigSchema.parse(pasteConfigOf(build, GEAR_SETPOINT));
        expect(() => assertBuildChecks(config)).not.toThrow();
    });

    it("does not let a taker's filter name a container's content while keeping the filter for the inserter's own hand", () => {
        const car_entities: RawEntity[] = [
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", 1.5, 1.5, { ...EAST, ...whitelist("iron-plate") }),
            ...belts(30, 3, 2.5, 1.5),
            at(11, "stack-inserter", 0.5, 3.5, { direction: 0, quality: "legendary" }),
            at(2, "electric-furnace", 0.5, 5.5),
        ];
        const { flows } = flowsFor(car_entities);
        expect(flows.chests.find(chest => chest.entity_number === 50)).toBeUndefined();
        expect(flows.machines.find(machine => machine.entity_number === 2)?.recipe).toBeNull();
        expect(flows.drop_hands.find(hand => hand.inserter === 10)?.items).toEqual([itemRef("iron-plate")]);

        const chest_build = importOf(encode(blueprintOf([
            at(50, "steel-chest", 0.5, 1.5),
            at(10, "stack-inserter", 1.5, 1.5, { ...EAST, ...whitelist("iron-plate") }),
            at(1, "assembling-machine-3", 3.5, 1.5, { recipe: "iron-gear-wheel", quality: "legendary" }),
            at(12, "stack-inserter", 5.5, 1.5, EAST),
            infinityChest(52, 6.5, 1.5, [], true),
        ])), { setpoint: GEAR_SETPOINT });
        expect(chest_build.chests.find(chest => chest.type === "buffer-chest")).toBeUndefined();
        expect(chest_build.notes).toContainEqual(expect.objectContaining({ code: "chest:item-unknown", entity_number: 50 }));
        expect(chest_build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced" }]);
    });

    it("treats an infinity chest 'at most' row as supplying nothing in every recipe-finder caller beside a supplying chest", () => {
        // 1. Direct inserter pickup (`flows-solve.ts` sourceItems and proven drops)
        const directDrop = (filters: readonly { name: string; count?: number; mode?: string }[]) => {
            const { flows } = flowsFor([
                infinityChest(1, 0.5, 1.5, filters),
                at(2, "stack-inserter", 1.5, 1.5, EAST),
                ...belts(10, 3, 2.5, 1.5),
                at(3, "stack-inserter", 4.5, 2.5, { direction: 0, quality: "legendary" }),
                at(4, "assembling-machine-3", 4.5, 4.5, { recipe: "iron-gear-wheel", quality: "legendary" }),
            ]);
            return {
                hand: flows.drop_hands.find(h => h.inserter === 2)?.items ?? [],
                proven: flows.proven_lane_feeds.get("10:2") ?? [],
            };
        };
        expect(directDrop([{ name: "iron-plate", count: 100, mode: "at-most" }])).toEqual({ hand: [], proven: [] });
        expect(directDrop([{ name: "iron-plate", count: 100, mode: "at-least" }])).toEqual({
            hand: [itemRef("iron-plate")],
            proven: [itemRef("iron-plate")],
        });
        expect(directDrop([
            { name: "iron-plate", count: 100, mode: "at-most" },
            { name: "copper-plate", count: 100, mode: "at-least" },
        ])).toEqual({
            hand: [itemRef("copper-plate")],
            proven: [itemRef("copper-plate")],
        });

        // 2. Output loader in `flows-solve.ts` (stubbed graph edge from loader to belt)
        const loaderFlow = (filters: readonly { name: string; count?: number; mode?: string }[]) => {
            const entities: RawEntity[] = [
                infinityChest(1, 5.5, 3.5, filters),
                at(2, "turbo-loader", 5.5, 5, { direction: 0, type: "output" }),
                at(3, "turbo-transport-belt", 7.5, 5.5, { direction: 4 }),
                at(4, "stack-inserter", 7.5, 4.5, NORTH),
                at(5, "steel-chest", 7.5, 3.5),
            ];
            const read = decodeBlueprint(encode(blueprintOf(entities)));
            if (read.kind !== "blueprint") throw new Error("not a blueprint");
            const world = worldOf(read.entities, worldDataOf(DATA));
            const kinds = byKind(read.entities);
            const geometry = geometryOf(world, kinds, geometryDataOf(DATA));
            const feeding: BuildWorld = { ...world, lineAfter: piece => piece.entity_number === 2 ? [world.piece(3)!] : world.lineAfter(piece) };
            const flows = flowsOf(feeding, geometry, kinds, { answers: {} }, flowsDataOf(DATA));
            return {
                unread: flows.unread,
                chest: flows.chests.find(c => c.entity_number === 5)?.items ?? [],
            };
        };
        expect(loaderFlow([{ name: "iron-plate", count: 100, mode: "at-most" }])).toEqual({ unread: [], chest: [] });
        expect(loaderFlow([{ name: "iron-plate", count: 100, mode: "at-least" }])).toEqual({
            unread: [{ code: "infinity-loader", entity_number: 3, lane: 1 }, { code: "infinity-loader", entity_number: 3, lane: 2 }],
            chest: [itemRef("iron-plate")],
        });

        // 3. Output loader in `shared-lanes.ts` (`laneDropsOf` / `shared_lanes`)
        const loaderShared = (filters: readonly { name: string; count?: number; mode?: string }[]) =>
            importOf(encode(blueprintOf([
                infinityChest(60, -0.5, 3.5, filters),
                at(25, "turbo-loader", 1, 3.5, { direction: 4, type: "output" }),
                ...beltsNorth(31, 2.5, 3.5, 4),
                at(11, "stack-inserter", 3.5, 1.5, EAST),
                at(1, "assembling-machine-3", 5.5, 1.5, { recipe: "iron-gear-wheel", quality: "legendary" }),
                at(12, "stack-inserter", 7.5, 1.5, EAST),
                infinityChest(52, 8.5, 1.5, [], true),
            ])), { setpoint: GEAR_SETPOINT }).shared_lanes ?? [];
        expect(loaderShared([
            { name: "iron-plate", count: 100, mode: "at-least" },
            { name: "copper-plate", count: 100, mode: "at-most" },
        ])).toEqual([]);
        expect(loaderShared([
            { name: "iron-plate", count: 100, mode: "at-least" },
            { name: "copper-plate", count: 100, mode: "at-least" },
        ]).map(lane => lane.others.map(item => item.name))).toEqual([["copper-plate"], ["copper-plate"]]);

        // 4. `front-end-supply.ts` (`stocksItems`)
        const checkStocks = (filters: readonly { name: string; count?: number; mode?: string }[]) => {
            const { world, kinds } = flowsFor([infinityChest(1, 0.5, 1.5, filters)]);
            return stocksItems(world, 1, new Map(kinds.map(e => [e.entity_number, e])));
        };
        expect(checkStocks([{ name: "iron-plate", count: 100, mode: "at-most" }])).toBe(false);
        expect(checkStocks([{ name: "iron-plate", count: 100, mode: "at-least" }])).toBe(true);
        expect(checkStocks([
            { name: "iron-plate", count: 100, mode: "at-most" },
            { name: "copper-plate", count: 100, mode: "at-least" },
        ])).toBe(true);
    });

    it("counts a recycler as a container source and filters its products by what may enter", () => {
        const all_iron = Array.from({ length: 80 }, (_, index) => slotFilter(index + 1, "iron-plate"));
        const { flows } = flowsFor([
            infinityChest(60, 0.5, 5.5, [{ name: "electronic-circuit", count: 100, mode: "at-least" }]),
            at(9, "stack-inserter", 0.5, 4.5, NORTH),
            at(2, "recycler", 1, 2),
            at(50, "car", 0.5, -1.5, { orientation: 0, trunk_inventory: { filters: all_iron } }),
            at(10, "stack-inserter", 2.5, -1.5, EAST),
            ...beltsNorth(31, 3.5, -0.5, 3),
        ]);
        expect(flows.chests.find(chest => chest.entity_number === 50)?.items).toEqual([itemRef("iron-plate")]);
    });

    it("does not report unsimulated-belt-item for a steel chest while its feeding belt still has an open lane question", () => {
        const build = importOf(encode(blueprintOf([
            ...beltsNorth(20, -1.5, 3.5, 4),
            at(9, "stack-inserter", -0.5, 1.5, EAST),
            at(50, "steel-chest", 0.5, 1.5),
            at(10, "stack-inserter", 1.5, 1.5, { ...EAST, ...whitelist("iron-plate") }),
            ...beltsNorth(31, 2.5, 3.5, 4),
            at(11, "stack-inserter", 3.5, 1.5, EAST),
            at(1, "assembling-machine-3", 5.5, 1.5, { recipe: "iron-gear-wheel", quality: "legendary" }),
            at(12, "stack-inserter", 7.5, 1.5, EAST),
            infinityChest(52, 8.5, 1.5, [], true),
        ])), { setpoint: GEAR_SETPOINT });
        expect(build.questions.map(q => q.key)).toEqual(["lane-item:20:1", "lane-item:20:2"]);
        expect(build.unsourced_chests).toBeUndefined();
    });

    it("does not invent phantom items from a taker's whitelist regardless of inserter entity numbering", () => {
        const multiWhitelist = (...names: string[]): Raw => ({
            use_filters: true,
            filter_mode: "whitelist",
            filters: names.map((name, index) => slotFilter(index + 1, name)),
        });

        // 1. iron-ore -> feeder -> car (iron-ore filter + free slots) -> taker(copper-ore, iron-ore) -> steel-chest -> furnace
        for (const [feeder_id, taker_id] of [[2, 4], [4, 2]] as const) {
            const build = importOf(encode(blueprintOf([
                infinityChest(1, 0.5, 1.5, [{ name: "iron-ore", count: 100, mode: "at-least" }]),
                at(feeder_id, "stack-inserter", 1.5, 1.5, EAST),
                at(3, "car", 3.5, 1.5, { orientation: 0, trunk_inventory: { filters: [slotFilter(1, "iron-ore")] } }),
                at(taker_id, "stack-inserter", 5.5, 1.5, { ...EAST, ...multiWhitelist("copper-ore", "iron-ore") }),
                at(5, "steel-chest", 6.5, 1.5),
                at(6, "stack-inserter", 7.5, 1.5, EAST),
                at(7, "electric-furnace", 9.5, 1.5),
                at(8, "stack-inserter", 11.5, 1.5, EAST),
                infinityChest(9, 12.5, 1.5, [], true),
            ])));
            expect(build.machines.map(m => m.recipe.name), `feeder=${feeder_id} taker=${taker_id}`).toEqual(["iron-plate"]);
            expect(build.notes.filter(n => n.code === "chest:item-unknown"), `feeder=${feeder_id} taker=${taker_id}`).toEqual([]);
        }

        // 2. iron-ore -> feeder -> car -> copper-only taker directly into furnace
        for (const [feeder_id, taker_id] of [[2, 4], [4, 2]] as const) {
            const build = importOf(encode(blueprintOf([
                infinityChest(1, 0.5, 1.5, [{ name: "iron-ore", count: 100, mode: "at-least" }]),
                at(feeder_id, "stack-inserter", 1.5, 1.5, EAST),
                at(3, "car", 3.5, 1.5, { orientation: 0 }),
                at(taker_id, "stack-inserter", 5.5, 1.5, { ...EAST, ...whitelist("copper-ore") }),
                at(7, "electric-furnace", 7.5, 1.5),
                at(8, "stack-inserter", 9.5, 1.5, EAST),
                infinityChest(9, 10.5, 1.5, [], true),
            ])));
            expect(build.machines, `direct feeder=${feeder_id} taker=${taker_id}`).toEqual([]);
        }

        // 3. iron-ore -> feeder -> car -> copper-only taker -> belt -> furnace
        for (const [feeder_id, taker_id] of [[2, 4], [4, 2]] as const) {
            const build = importOf(encode(blueprintOf([
                infinityChest(1, 0.5, 1.5, [{ name: "iron-ore", count: 100, mode: "at-least" }]),
                at(feeder_id, "stack-inserter", 1.5, 1.5, EAST),
                at(3, "car", 3.5, 1.5, { orientation: 0 }),
                at(taker_id, "stack-inserter", 5.5, 1.5, { ...EAST, ...whitelist("copper-ore") }),
                ...beltsNorth(10, 6.5, 3.5, 4),
                at(6, "stack-inserter", 7.5, 1.5, EAST),
                at(7, "electric-furnace", 9.5, 1.5),
                at(8, "stack-inserter", 11.5, 1.5, EAST),
                infinityChest(9, 12.5, 1.5, [], true),
            ])));
            expect(build.machines, `belted feeder=${feeder_id} taker=${taker_id}`).toEqual([]);
        }

        // 4. iron-ore -> car -> unfiltered arm -> eastbound belt -> whitelisted belt pickup -> steel-chest -> furnace (and direct copper-only belt pickup -> furnace)
        const belt_to_chest = importOf(encode(blueprintOf([
            infinityChest(1, 0.5, 1.5, [{ name: "iron-ore", count: 100, mode: "at-least" }]),
            at(2, "stack-inserter", 1.5, 1.5, EAST),
            at(3, "car", 3.5, 1.5, { orientation: 0, trunk_inventory: { filters: [slotFilter(1, "iron-ore")] } }),
            at(4, "stack-inserter", 5.5, 1.5, EAST),
            at(5, "transport-belt", 6.5, 1.5, { direction: 4 }),
            at(6, "transport-belt", 7.5, 1.5, { direction: 4 }),
            at(7, "bulk-inserter", 7.5, 2.5, { direction: 0, ...multiWhitelist("iron-ore", "copper-ore") }),
            at(8, "steel-chest", 7.5, 3.5),
            at(9, "stack-inserter", 8.5, 3.5, EAST),
            at(10, "electric-furnace", 10.5, 3.5),
            at(11, "stack-inserter", 12.5, 3.5, EAST),
            infinityChest(12, 13.5, 3.5, [], true),
        ])));
        expect(belt_to_chest.machines.map(m => m.recipe.name)).toEqual(["iron-plate"]);
        expect(belt_to_chest.notes.filter(n => n.code === "chest:item-unknown")).toEqual([]);

        const belt_copper_only = importOf(encode(blueprintOf([
            infinityChest(1, 0.5, 1.5, [{ name: "iron-ore", count: 100, mode: "at-least" }]),
            at(2, "stack-inserter", 1.5, 1.5, EAST),
            at(3, "car", 3.5, 1.5, { orientation: 0, trunk_inventory: { filters: [slotFilter(1, "iron-ore")] } }),
            at(4, "stack-inserter", 5.5, 1.5, EAST),
            at(5, "transport-belt", 6.5, 1.5, { direction: 4 }),
            at(6, "transport-belt", 7.5, 1.5, { direction: 4 }),
            at(7, "bulk-inserter", 7.5, 2.5, { direction: 0, ...whitelist("copper-ore") }),
            at(10, "electric-furnace", 7.5, 4.5),
            at(11, "stack-inserter", 9.5, 4.5, EAST),
            infinityChest(12, 10.5, 4.5, [], true),
        ])));
        expect(belt_copper_only.machines).toEqual([]);

        // 5. Competing feeds to a furnace: fed car (iron-ore) + direct copper-ore infinity chest must stay ambiguous in either ID order.
        for (const [feeder_id, taker_id] of [[2, 4], [4, 2]] as const) {
            const build = importOf(encode(blueprintOf([
                infinityChest(1, 0.5, 1.5, [{ name: "iron-ore", count: 100, mode: "at-least" }]),
                at(feeder_id, "stack-inserter", 1.5, 1.5, EAST),
                at(3, "car", 3.5, 1.5, { orientation: 0, trunk_inventory: { filters: [slotFilter(1, "iron-ore")] } }),
                at(taker_id, "stack-inserter", 5.5, 1.5, { ...EAST, ...whitelist("iron-ore") }),
                at(7, "electric-furnace", 7.5, 1.5),
                infinityChest(13, 7.5, -1.5, [{ name: "copper-ore", count: 100, mode: "at-least" }]),
                at(14, "stack-inserter", 7.5, -0.5, { direction: 0, quality: "legendary" }),
                at(8, "stack-inserter", 9.5, 1.5, EAST),
                infinityChest(9, 10.5, 1.5, [], true),
            ])));
            expect(build.machines, `competing feeder=${feeder_id} taker=${taker_id}`).toEqual([]);
        }
    });

    it("refuses slots-reject and non-supplying containers through Check without mixed-stack belt noise", () => {
        const all_copper = Array.from({ length: 80 }, (_, index) => slotFilter(index + 1, "copper-plate"));
        const checkMsg = (container: RawEntity, out_x: number) => {
            const build = importOf(encode(blueprintOf([
                infinityChest(1, 1.5, 0.5, [{ name: "iron-plate", count: 100, mode: "exactly" }], true),
                at(2, "bulk-inserter", 2.5, 0.5, { direction: 12 }),
                container,
                at(4, "bulk-inserter", out_x, 0.5, { direction: 12 }),
                at(5, "transport-belt", out_x + 1, 0.5, { direction: 4 }),
                at(6, "transport-belt", out_x + 2, 0.5, { direction: 4 }),
                at(7, "bulk-inserter", out_x + 1, 1.5, { direction: 0 }),
                at(8, "assembling-machine-2", out_x + 1, 3.5, { recipe: "iron-gear-wheel" }),
                at(9, "bulk-inserter", out_x + 1, 5.5, { direction: 0 }),
                at(10, "steel-chest", out_x + 1, 6.5),
            ])));
            const cfg = ConfigSchema.parse(pasteConfigOf(build, GEAR_SETPOINT));
            try { assertBuildChecks(cfg); return null; } catch (error) { return error instanceof Error ? error.message : String(error); }
        };
        expect(checkMsg(at(3, "car", 4, 0, { orientation: 0, trunk_inventory: { filters: all_copper } }), 5.5)).toMatch(/its open slots accept nothing that is brought/);
        expect(checkMsg(infinityChest(3, 3.5, 0.5, [], true), 4.5)).toMatch(/its settings supply nothing/);
    });
});
