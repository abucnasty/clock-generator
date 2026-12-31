/** The modules of an entity, by slot */
import type { ItemRef } from "../../data/item-ref";
import type { EntityRecord } from "../../entities/record/all";
import type { StoredItems, StoredModule } from "../../entities/record/items";
import { kindOf } from "../../entities/record/kinds";
import { beaconQualityInfo } from "./beacon-reach";
import { recordsByNumber, unchanged, withRecords, withSettings, type LayoutEdit } from "./records";
import { missingEntity, refused } from "./refusals";
import { prototypeOf, withFields } from "./standing";
import type { EditData, EditPrototype, EditRefusalCode } from "./types";

/** Effective module slots of a prototype at a given quality (using beacon quality scaling when present). */
export function moduleSlotsOfPrototype(row: Pick<EditPrototype, "module_slots" | "beacon"> | undefined, quality?: string): number {
    if (row === undefined) return 0;
    const beacon = beaconQualityInfo(row, quality);
    if (beacon !== null) return beacon.module_slots;
    return row.module_slots ?? 0;
}

/** Why an entity of this prototype cannot have a module in one of these slots */
function moduleProblem(
    row: EditPrototype,
    held: readonly { name: string; slot: number }[],
    count = held.length,
    quality?: string,
    check_allowed = true,
): EditRefusalCode | undefined {
    const module_slots = moduleSlotsOfPrototype(row, quality);
    if (held.some(({ slot }) => slot >= module_slots) || count > module_slots) return "no-module-room";
    if (!check_allowed) return undefined;
    const allowed = row.modules ?? [];
    return held.some(({ name }) => !allowed.includes(name)) ? "module-not-allowed" : undefined;
}

const bySlot = (modules: readonly ({ name: string } | null)[]) => modules.flatMap((held, slot) => held === null ? [] : [{ name: held.name, slot }]);

/** Why the modules of an entity do not fit once it is of another prototype (or quality when `check_allowed` is false). */
export function heldModulesProblem(record: EntityRecord, data: EditData, prototype: string, quality: string | undefined, check_allowed = true): EditRefusalCode | undefined {
    const [from, to] = [prototypeOf(data, record.prototype), prototypeOf(data, prototype)];
    const module_inventory = from?.module_inventory ?? to?.module_inventory;
    if (module_inventory === undefined || to === undefined) return undefined;
    const { modules = [], item_requests = [] } = record as StoredItems;
    // a wrong blueprint can have two in one slot, or two of one module
    const more = item_requests.filter(({ inventory }) => inventory === module_inventory);
    const held = [...bySlot(modules), ...more.map(({ item: { name }, slot = 0 }) => ({ name, slot }))];
    // the count of a request can be any number
    return moduleProblem(to, held, more.reduce((sum, { count = 1 }) => sum + Math.max(1, Math.floor(count)), bySlot(modules).length), quality, check_allowed);
}

const toStoredModule = (item: ItemRef | null): StoredModule | null =>
    item && { name: item.name, ...(item.quality !== "normal" && item.quality !== undefined && { quality: item.quality }) };

const trimTrailingNulls = (modules: readonly (StoredModule | null)[]): (StoredModule | null)[] =>
    modules.slice(0, modules.reduce((length, item, slot) => item === null ? length : slot + 1, 0));

/** The record with these modules, each in the slot of its place, and with all else that it requests */
function withModules(record: EntityRecord, module_inventory: number, modules: readonly (ItemRef | null)[]): EntityRecord {
    const others = (record as StoredItems).item_requests?.filter(({ inventory }) => inventory !== module_inventory) ?? [];
    // the game leaves out the quality `normal`, and a list ends with its last module
    const held = trimTrailingNulls(modules.map(toStoredModule));
    // Clear only the blueprint key `items`, leaving any unrelated `blueprint_rest.modules` or `blueprint_rest.item_requests` untouched.
    const cleared = withSettings(record, { items: undefined });
    return withFields(cleared, {
        modules: held.length === 0 ? undefined : held,
        item_requests: others.length === 0 ? undefined : others,
    });
}

const RAW_ITEMS_REASON = "This entity has unread item requests in the blueprint. Edit its modules in Factorio so those requests are not lost.";
const hasRawItems = (record: EntityRecord): boolean =>
    record.blueprint_rest !== undefined && Object.hasOwn(record.blueprint_rest, "items");

/** One single-slot module change: `null` clears that slot. */
export interface ModuleSlotChange {
    slot: number;
    module: ItemRef | null;
}

/** Where a stored `record.modules[slot]` entry belongs in the module editor. */
export type StoredModulePlace = { kind: "slot"; slot: number } | { kind: "extra-module"; slot: number };

/** Where an `item_requests` entry belongs in the module editor. */
export type ItemRequestPlace = { kind: "slot"; slot: number } | { kind: "item-request" };

/** Assigns a stored `record.modules[slot]` entry to a real slot (`0 <= slot < slot_count`) or its own unusual line. */
export function storedModulePlaceOf(slot: number, slot_count: number): StoredModulePlace {
    return slot >= 0 && slot < slot_count ? { kind: "slot", slot } : { kind: "extra-module", slot };
}

/** Assigns an `item_requests` entry to a real slot (module inventory and `0 <= slot < slot_count`) or its own unusual line. */
export function itemRequestPlaceOf(
    req: { inventory?: number; slot?: number },
    module_inventory: number | undefined,
    slot_count: number,
): ItemRequestPlace {
    return module_inventory !== undefined
        && req.inventory === module_inventory
        && req.slot !== undefined
        && req.slot >= 0
        && req.slot < slot_count
        ? { kind: "slot", slot: req.slot }
        : { kind: "item-request" };
}

/**
 * Sets each named real module slot (`0 <= slot < slot_count`) to exactly the given module (or clears it when `null`),
 * removing both its entry in `modules` and every `item_requests` entry belonging to that real slot.
 * Clearing an extra stored slot (`slot >= slot_count`) removes only `modules[slot]` and leaves separately listed
 * out-of-range `item_requests` untouched. Untouched slots, requests in other inventories, slotless requests, and
 * out-of-range requests stay byte-for-byte unchanged. Refuses without losing data when `blueprint_rest.items` holds
 * unread raw requests, and allows clearing stored slots even on prototypes that currently have zero module slots.
 */
export function setModuleSlots(numbers: readonly number[], changes: readonly ModuleSlotChange[]): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0 || changes.length === 0) return unchanged(build);
        const missing = missingEntity(recordsByNumber(build), numbers);
        if (missing !== undefined) return missing;
        for (const { slot, module } of changes) {
            if (!Number.isSafeInteger(slot) || slot < 0) return refused("no-module-room", numbers);
            if (module !== null && (typeof module.name !== "string" || module.name === "" || (module.quality !== undefined && typeof module.quality !== "string"))) {
                return refused("wrong-value", numbers);
            }
        }
        const only_clears = changes.every(({ module }) => module === null);
        const slot_set = new Set(changes.map(({ slot }) => slot));
        const changed = withRecords(build, numbers, record => {
            const { entity_number, prototype, kind, quality } = record;
            if (hasRawItems(record)) return refused("wrong-value", [entity_number], { reason: RAW_ITEMS_REASON });
            const row = prototypeOf(data, prototype);
            if (row === undefined || kindOf(prototype, row.type) !== kind) return refused("no-module-room", [entity_number]);
            if (!only_clears && row.module_inventory === undefined) return refused("no-module-room", [entity_number]);
            const slot_count = moduleSlotsOfPrototype(row, quality);
            const allowed = row.modules ?? [];
            const before = (record as StoredItems).modules ?? [];
            const before_requests = (record as StoredItems).item_requests;
            const module_inventory = row.module_inventory;
            for (const { slot, module } of changes) {
                if (module !== null) {
                    if (slot >= slot_count) return refused("no-module-room", [entity_number]);
                    if (!allowed.includes(module.name)) return refused("module-not-allowed", [entity_number]);
                } else {
                    const place = storedModulePlaceOf(slot, slot_count);
                    if (place.kind === "extra-module" && slot >= before.length) {
                        return refused("no-module-room", [entity_number]);
                    }
                }
            }
            const next: (StoredModule | null)[] = before.slice();
            for (const { slot, module } of changes) {
                while (next.length <= slot) next.push(null);
                next[slot] = toStoredModule(module);
            }
            const held = trimTrailingNulls(next);
            const next_requests = before_requests === undefined
                ? undefined
                : before_requests.filter(req => {
                    const req_place = itemRequestPlaceOf(req, module_inventory, slot_count);
                    return !(req_place.kind === "slot" && slot_set.has(req_place.slot));
                });
            const changed_requests = next_requests !== undefined && next_requests.length !== before_requests!.length;
            return withFields(record, {
                modules: held.length === 0 ? undefined : held,
                ...(changed_requests && { item_requests: next_requests.length === 0 ? undefined : next_requests }),
            });
        });
        return "kind" in changed ? changed : { ...unchanged(build), build: changed };
    };
}

/** Removes a single `item_requests` entry by its index, leaving every other request and every module slot untouched. */
export function removeItemRequest(entity_number: number, index: number): LayoutEdit {
    return (build) => {
        const missing = missingEntity(recordsByNumber(build), [entity_number]);
        if (missing !== undefined) return missing;
        if (!Number.isSafeInteger(index) || index < 0) return refused("wrong-value", [entity_number]);
        const changed = withRecords(build, [entity_number], record => {
            if (hasRawItems(record)) return refused("wrong-value", [entity_number], { reason: RAW_ITEMS_REASON });
            const existing = (record as StoredItems).item_requests ?? [];
            if (index >= existing.length) return refused("wrong-value", [entity_number]);
            const remaining = existing.filter((_, i) => i !== index);
            return withFields(record, { item_requests: remaining.length === 0 ? undefined : remaining });
        });
        return "kind" in changed ? changed : { ...unchanged(build), build: changed };
    };
}

/** Puts modules into machines, drills, silos and beacons: a list by slot, `null` for an empty slot. It replaces those that are there. */
export function setModules(numbers: readonly number[], modules: readonly (ItemRef | null)[]): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const missing = missingEntity(recordsByNumber(build), numbers);
        if (missing !== undefined) return missing;
        if (modules.some(item => item !== null && item.quality !== undefined && typeof item.quality !== "string")) return refused("wrong-value", numbers);
        const changed = withRecords(build, numbers, record => {
            const { entity_number, prototype, kind, quality } = record;
            const row = prototypeOf(data, prototype);
            if (row?.module_inventory === undefined || kindOf(prototype, row.type) !== kind) return refused("no-module-room", [entity_number]);
            const problem = moduleProblem(row, bySlot(modules), undefined, quality);
            return problem === undefined ? withModules(record, row.module_inventory, modules) : refused(problem, [entity_number]);
        });
        return "kind" in changed ? changed : { ...unchanged(build), build: changed };
    };
}
