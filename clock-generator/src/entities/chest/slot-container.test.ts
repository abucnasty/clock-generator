import { describe, expect, it } from "vitest";
import "../../data/factorio-data-file";
import { SlotContainer } from "./slot-container";
import { askPartsOfConfig } from "../../../tests/core/core-part";
import { ConfigSchema } from "../../config";
import { chestAcceptsItem } from "../../config/inserter-coverage-validator";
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
