import { describe, expect, it } from "vitest";
import "../../data/factorio-data-file";
import { SlotContainer } from "./slot-container";
import { askPartsOfConfig } from "../../../tests/core/core-part";
import { ConfigSchema, chestAcceptsItem } from "../../config";
import { itemRef } from "../../data/item-ref";
import { itemsPutInto } from "./items-put-into";


describe("a car, a tank or a cargo wagon from its config", () => {
    it.each(['car', 'tank', 'cargo-wagon'] as const)('keeps blocked slots on a %s, without treating them as cargo', type => {
        const count = type === 'cargo-wagon' ? 40 : 80;
        const slot_filters = Array.from({ length: count - 1 }, (_, i) => ({ slot: i + 2, blocked: true as const }));
        const chest = SlotContainer.fromConfig({ type, id: 1, slot_filters }, [{ name: "iron-plate", quality: "normal" }]);
        expect(chest.getCapacity({ name: "iron-plate", quality: "normal" })).toBe(100);
        expect(chest.getItemFilters()).toEqual([{ name: "iron-plate", quality: "normal" }]);
        const config = ConfigSchema.parse({
            setpoint: {item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1},
            machines: [{id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0}],
            belts: [], inserters: [], chests: [{type, id: 1, slot_filters}, {type: 'infinity-chest', id: 2,
                item_filter: ['iron-plate','copper-plate'].map(name => ({item_name: itemRef(name), request_count: 100}))}],
        });
        const container = 'chest:1', item = itemRef('iron-plate');
        const fill = {container_add: {container, item, quantity: 100}};
        const {answers: [empty, , full, slots, cloned]} = askPartsOfConfig(config, [
            {container_room: {container, item}}, fill, {container_room: {container, item}},
            {slots: {container, filters: true}}, {slots: {container, filters: true, clone: true}},
        ]);
        expect(empty).toEqual({room: 100, full: false});
        expect(full).toEqual({room: 0, full: true});
        expect(slots).toEqual([[item, 100, null], ...slot_filters.map(() => [null, 0, {blocked: true}])]);
        expect(cloned).toEqual(slots);
        expect(() => askPartsOfConfig(config, [fill, {container_add: {container, item: { name: "copper-plate", quality: "normal" }, quantity: 1}}])).toThrow('no room');
    });

    it('takes no item into a blocked slot, and keeps blocked slots out of available capacity', () => {
        const config = { type: 'cargo-wagon' as const, id: 1,
            slot_filters: Array.from({ length: 40 }, (_, i) => ({ slot: i + 1, blocked: true as const })) };
        const chest = SlotContainer.fromConfig(config);
        expect(chest.getCapacity()).toBe(0);
        expect(chest.getCapacity({ name: "iron-plate", quality: "normal" })).toBe(0);
        expect(chest.getItemFilters()).toEqual([]);
        expect(chest.acceptsItem({ name: "iron-plate", quality: "normal" })).toBe(false);
        expect(chestAcceptsItem(config, { name: "iron-plate", quality: "normal" })).toBe(false);
        expect(chestAcceptsItem({ ...config, slot_filters: config.slot_filters.slice(1) }, { name: "iron-plate", quality: "normal" })).toBe(true);
        expect(() => SlotContainer.fromConfig({ type: 'car', id: 1, slot_filters: [{ slot: 1, blocked: true }], contents: [{ slot: 1, item: { name: "iron-plate", quality: "normal" }, count: 1 }] }))
            .toThrow('slot 1 is blocked and cannot hold Item "Iron plate" (normal quality)');
        expect(() => SlotContainer.fromConfig({ type: 'car', id: 1, slot_filters: [{ slot: 1, blocked: true }, { slot: 1, item: { name: "iron-plate", quality: "normal" } }] }))
            .toThrow('slot 1 is filtered twice');
    });

    it('takes from a belt with an empty lane only the items on the belt, never the empty lane', () => {
        const config = ConfigSchema.parse({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [],
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
            inserters: [{ id: 7, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 4 } }],
            chests: [{ type: 'car', id: 4 }],
        });
        const beltItems = (id: number) => config.belts.find(belt => belt.id === id)!.lanes.map(lane => lane.ingredient);
        const items = itemsPutInto(config, 4, { machineOutputs: () => [], beltItems });
        expect(items).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(SlotContainer.fromConfig({ type: 'car', id: 4 }, items).getCapacity()).toBeGreaterThan(0);
    });

    describe("fed by another container through an inserter without filters", () => {
        const chest = (id: number) => ({ type: "chest" as const, id });
        const arm = (from: number, to: number, ...filters: string[]) => ({ source: chest(from), sink: chest(to), ...(filters.length > 0 && { filters: filters.map(name => itemRef(name)) }) });
        const gives = (id: number, ...items: string[]) => ({ id, type: "infinity-chest", item_filter: items.map(name => ({ item_name: itemRef(name), request_count: 100 })) });
        const car = (id: number, more = {}) => ({ id, type: "car", ...more });
        /** The names of the items put into the chest `into` */
        const putInto = (into: number, chests: object[], inserters: object[]) => {
            const config = ConfigSchema.parse({ setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 }, machines: [], belts: [], chests, inserters });
            return itemsPutInto(config, into, { machineOutputs: () => [], beltItems: () => [] }).map(item => item.name);
        };

        it.each([
            { name: "a car", chests: [car(2)], inserters: [arm(1, 2), arm(2, 3)] },
            { name: "two cars", chests: [car(2), car(4)], inserters: [arm(4, 3), arm(2, 4), arm(1, 2)] },
            { name: "a silo", chests: [{ id: 2, type: "rocket-silo" }], inserters: [arm(1, 2), arm(2, 3)] },
            { name: "a car whose own inserter names it", chests: [car(2)], inserters: [arm(1, 2, "iron-plate"), arm(2, 3)] },
        ])("gets what goes through $name", ({ chests, inserters }) => {
            expect(putInto(3, [gives(1, "iron-plate"), ...chests, car(3)], inserters)).toEqual(["iron-plate"]);
        });

        it("lists what the other container holds at the start first, then what is put into it", () => {
            const stocked = car(2, { contents: [{ slot: 1, item: itemRef("coal"), count: 1 }] });
            expect(putInto(3, [gives(1, "iron-plate", "copper-plate"), stocked, car(3), gives(4, "stone")], [arm(2, 3), arm(4, 3), arm(1, 2)]))
                .toEqual(["coal", "iron-plate", "copper-plate", "stone"]);
        });

        it("gets no item that has no slot in the other container, and none that a silo keeps", () => {
            const only = (id: number, item: string) => car(id, { slot_filters: Array.from({ length: 80 }, (_, k) => k === 0 ? { slot: 1, item: itemRef(item) } : { slot: k + 1, blocked: true }) });
            const plates = gives(1, "iron-plate", "copper-plate");
            expect(putInto(3, [plates, only(2, "copper-plate"), car(3)], [arm(1, 2), arm(2, 3)])).toEqual(["copper-plate"]);
            // each of two ways to the same car lets another item through
            expect(putInto(3, [plates, only(2, "copper-plate"), car(3), only(4, "iron-plate"), car(5)], [arm(1, 5), arm(5, 2), arm(5, 4), arm(2, 3), arm(4, 3)])).toEqual(["copper-plate", "iron-plate"]);
            const silo = (recipe_quality: string) => [gives(1, "rocket-fuel", "iron-plate"), { id: 2, type: "rocket-silo", recipe_quality }, car(3)];
            expect(putInto(3, silo("normal"), [arm(1, 2), arm(2, 3)])).toEqual(["iron-plate"]);
            expect(putInto(3, silo("rare"), [arm(1, 2), arm(2, 3)])).toEqual(["rocket-fuel", "iron-plate"]);
        });

        it("ends in a ring of cars, each with every item that gets into the ring", () => {
            const two = [gives(1, "iron-plate"), car(2), car(3)], ring = [arm(1, 2), arm(2, 3), arm(3, 2)];
            expect([2, 3].map(id => putInto(id, two, ring))).toEqual([["iron-plate"], ["iron-plate"]]);
            const three = [...two, car(4), gives(5, "copper-plate")], round = [arm(1, 2), arm(2, 3), arm(3, 4), arm(4, 2), arm(5, 4)];
            expect([2, 3, 4].map(id => putInto(id, three, round).sort())).toEqual(Array(3).fill(["copper-plate", "iron-plate"]));
            expect(putInto(2, [car(2)], [arm(2, 2)])).toEqual([]);
            expect(putInto(3, [car(2), car(3)], [arm(2, 3), arm(3, 2)])).toEqual([]);
        });
    });

    it('still refuses unknown item names in slot filters', () => {
        expect(() => SlotContainer.fromConfig({ type: 'car', id: 1, slot_filters: [{ slot: 1, item: { name: "unknown-blocker", quality: "normal" } }] })).toThrow();
    });

    it("has the slots of the game data, a wagon's by its quality, with its slot filters", () => {
        expect(SlotContainer.fromConfig({ type: "car", id: 1 }).slot_count).toBe(80);
        expect(SlotContainer.fromConfig({ type: "tank", id: 1 }).slot_count).toBe(80);
        expect(SlotContainer.fromConfig({ type: "cargo-wagon", id: 1 }).slot_count).toBe(40);
        const wagon = SlotContainer.fromConfig({ type: "cargo-wagon", id: 1, quality: "legendary", slot_filters: [{ slot: 100, item: { name: "coal", quality: "normal" } }] });
        expect(wagon.slot_count).toBe(100);
        expect(wagon.slot_filters[99]).toEqual({ name: "coal", quality: "normal" });
        expect(wagon.acceptsItem({ name: "coal", quality: "normal" })).toBe(true);
        expect(wagon.getItemFilters()).toEqual([{ name: "coal", quality: "normal" }]);
    });

    it("refuses slot filters and contents it cannot hold", () => {
        expect(() => SlotContainer.fromConfig({ type: "cargo-wagon", id: 3, slot_filters: [{ slot: 41, item: { name: "coal", quality: "normal" } }] }))
            .toThrow("Cargo wagon 3: slot filter 41 is past its 40 slots");
        expect(() => SlotContainer.fromConfig({ type: "car", id: 3, contents: [{ slot: 1, item: { name: "coal", quality: "normal" }, count: 51 }] }))
            .toThrow('Car 3: 51 Item "Coal" (normal quality) in slot 1, more than a stack of 50');
        expect(() => SlotContainer.fromConfig({ type: "car", id: 3, slot_filters: [{ slot: 2, item: { name: "coal", quality: "normal" } }],
            contents: [{ slot: 2, item: { name: "wood", quality: "normal" }, count: 1 }] })).toThrow('Car 3: slot 2 is filtered to Item "Coal" (normal quality) and cannot hold Item "Wood" (normal quality)');
        expect(() => SlotContainer.fromConfig({ type: "car", id: 3, slot_filters: [{ slot: 2, item: { name: "coal", quality: "normal" } }, { slot: 2, item: { name: "wood", quality: "normal" } }] }))
            .toThrow("Car 3: slot 2 is filtered twice");
    });
});
