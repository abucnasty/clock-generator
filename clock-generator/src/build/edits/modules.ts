/** The modules of an entity, by slot */
import type { ItemRef } from "../../data/item-ref";
import type { EntityRecord } from "../../entities/record/all";
import type { StoredItems, StoredModule } from "../../entities/record/items";
import { kindOf } from "../../entities/record/kinds";
import { recordsByNumber, unchanged, withRecords, withSettings, type LayoutEdit } from "./records";
import { missingEntity, refused } from "./refusals";
import { prototypeOf } from "./standing";
import type { EditData, EditPrototype, EditRefusalCode } from "./types";

/** Why an entity of this prototype cannot have a module in one of these slots */
function moduleProblem({ module_slots = 0, modules = [] }: EditPrototype, held: readonly { name: string; slot: number }[], count = held.length): EditRefusalCode | undefined {
    if (held.some(({ slot }) => slot >= module_slots) || count > module_slots) return "no-module-room";
    return held.some(({ name }) => !modules.includes(name)) ? "module-not-allowed" : undefined;
}

const bySlot = (modules: readonly ({ name: string } | null)[]) => modules.flatMap((held, slot) => held === null ? [] : [{ name: held.name, slot }]);

/** Why the modules of an entity do not fit once it is of another prototype */
export function heldModulesProblem(record: EntityRecord, data: EditData, prototype: string): EditRefusalCode | undefined {
    const [from, to] = [prototypeOf(data, record.prototype), prototypeOf(data, prototype)];
    const module_inventory = from?.module_inventory ?? to?.module_inventory;
    if (module_inventory === undefined || to === undefined) return undefined;
    const { modules = [], item_requests = [] } = record as StoredItems;
    // a wrong blueprint can have two in one slot, or two of one module
    const more = item_requests.filter(({ inventory }) => inventory === module_inventory);
    const held = [...bySlot(modules), ...more.map(({ item: { name }, slot = 0 }) => ({ name, slot }))];
    // the count of a request can be any number
    return moduleProblem(to, held, more.reduce((sum, { count = 1 }) => sum + Math.max(1, Math.floor(count)), bySlot(modules).length));
}

/** The record with these modules, each in the slot of its place, and with all else that it requests */
function withModules(record: EntityRecord, module_inventory: number, modules: readonly (ItemRef | null)[]): EntityRecord {
    const others = (record as StoredItems).item_requests?.filter(({ inventory }) => inventory !== module_inventory) ?? [];
    // the game leaves out the quality `normal`, and a list ends with its last module
    const held = modules.slice(0, modules.reduce((length, item, slot) => item === null ? length : slot + 1, 0))
        .map((item): StoredModule | null => item && { name: item.name, ...(item.quality !== "normal" && item.quality !== undefined && { quality: item.quality }) });
    const { items: _items, ...changed } = withSettings(record, {
        items: undefined, modules: held.length === 0 ? undefined : held, item_requests: others.length === 0 ? undefined : others,
    }) as EntityRecord & { items?: unknown };
    return changed as EntityRecord;
}

/** Puts modules into machines, drills, silos and beacons: a list by slot, `null` for an empty slot. It replaces those that are there. */
export function setModules(numbers: readonly number[], modules: readonly (ItemRef | null)[]): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const missing = missingEntity(recordsByNumber(build), numbers);
        if (missing !== undefined) return missing;
        if (modules.some(item => item !== null && item.quality !== undefined && typeof item.quality !== "string")) return refused("wrong-value", numbers);
        const changed = withRecords(build, numbers, record => {
            const { entity_number, prototype, kind } = record;
            const row = prototypeOf(data, prototype);
            if (row?.module_inventory === undefined || kindOf(prototype, row.type) !== kind) return refused("no-module-room", [entity_number]);
            const problem = moduleProblem(row, bySlot(modules));
            return problem === undefined ? withModules(record, row.module_inventory, modules) : refused(problem, [entity_number]);
        });
        return "kind" in changed ? changed : { ...unchanged(build), build: changed };
    };
}
