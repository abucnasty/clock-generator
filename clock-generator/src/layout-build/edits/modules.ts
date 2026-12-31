/** The modules of an entity: what its blueprint entry requests for the module inventory */
import { missingEntity, refused } from "../../build/edits/refusals";
import { prototypeOf, withFields } from "../../build/edits/standing";
import type { EditData, EditPrototype, EditRefusalCode } from "../../build/edits/types";
import type { ItemRef } from "../../data/item-ref";
import { entitiesByNumber, entitiesOf, unchanged, type RawEntity } from "./blueprint";
import { editedBuild } from "./edited-build";
import type { LayoutEdit } from "./types";

/** A request of `items`: an item, and the slots of the inventories that it goes into */
interface ItemRequest { id: { name: string; quality?: string }; items?: { in_inventory?: { inventory: number; stack: number; count?: number }[]; [key: string]: unknown }; [key: string]: unknown }

const requestsOf = ({ items }: RawEntity): ItemRequest[] => Array.isArray(items) ? items as ItemRequest[] : [];

/** Why an entity of this prototype cannot have a module in one of these slots */
function moduleProblem({ module_slots = 0, modules = [] }: EditPrototype, held: readonly { name: string; stack: number }[]): EditRefusalCode | undefined {
    if (held.some(({ stack }) => stack >= module_slots) || held.length > module_slots) return "no-module-room";
    return held.some(({ name }) => !modules.includes(name)) ? "module-not-allowed" : undefined;
}

/** Why the modules of an entity do not fit once it is of another prototype */
export function heldModulesProblem(entity: RawEntity, data: EditData, name: string): EditRefusalCode | undefined {
    const [from, to] = [prototypeOf(data, entity.name), prototypeOf(data, name)];
    const inventory = from?.module_inventory ?? to?.module_inventory;
    if (inventory === undefined || to === undefined) return undefined;
    return moduleProblem(to, requestsOf(entity).flatMap(({ id, items }) => (items?.in_inventory ?? []).filter(slot => slot.inventory === inventory)
        .flatMap(({ stack, count = 1 }) => Array.from({ length: Math.max(1, count) }, () => ({ name: id.name, stack })))));
}

/** The entity with these modules, each in the slot of its place, and with all else that it requests */
function withModules(entity: RawEntity, inventory: number, modules: readonly (ItemRef | null)[]): RawEntity {
    const others = requestsOf(entity).flatMap(request => {
        const slots = request.items?.in_inventory;
        if (!slots?.some(slot => slot.inventory === inventory)) return [request];
        const kept = slots.filter(slot => slot.inventory !== inventory);
        const items = withFields(request.items!, { in_inventory: kept.length === 0 ? undefined : kept });
        return Object.keys(items).length === 0 ? [] : [{ ...request, items }];
    });
    // the game writes one request for all slots of a module, and leaves out the quality `normal`
    const requests = new Map<string, ItemRequest>();
    for (const [stack, item] of modules.entries()) {
        if (item === null) continue;
        const { name, quality } = item;
        const request = requests.get(`${name}/${quality}`) ?? { id: { name, ...(quality !== "normal" && { quality }) }, items: { in_inventory: [] } };
        request.items!.in_inventory!.push({ inventory, stack });
        requests.set(`${name}/${quality}`, request);
    }
    const items = [...others, ...requests.values()];
    return withFields(entity, { items: items.length === 0 ? undefined : items });
}

/** Puts modules into machines, drills, silos and beacons: a list by slot, `null` for an empty slot. It replaces those that are there. */
export function setModules(numbers: readonly number[], modules: readonly (ItemRef | null)[]): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const present = entitiesByNumber(build);
        const missing = missingEntity(present, numbers);
        if (missing !== undefined) return missing;
        const held = modules.flatMap((item, stack) => item === null ? [] : [{ name: item.name, stack }]);
        const changed = new Map<number, RawEntity>();
        for (const number of numbers) {
            const entity = present.get(number)!;
            const prototype = prototypeOf(data, entity.name);
            if (prototype?.module_inventory === undefined) return refused("no-module-room", [number]);
            const problem = moduleProblem(prototype, held);
            if (problem !== undefined) return refused(problem, [number]);
            changed.set(number, withModules(entity, prototype.module_inventory, modules));
        }
        return editedBuild(build, data, { entities: entitiesOf(build).map(entity => changed.get(entity.entity_number) ?? entity) });
    };
}
