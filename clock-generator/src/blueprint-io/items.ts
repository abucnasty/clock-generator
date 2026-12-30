/** The game's key `items`, from and to the modules and the other requests of a record (entities/record/items.ts) */
import { MODULE_SLOT_LIMIT, REQUESTED_ITEM, type ItemRequest, type StoredItems, type StoredModule } from "../entities/record/items";
import { isRecord, type FieldPath } from "../entities/record/refusal";
import { ownedKeyInRest, ownedValue, withRest, writtenValue } from "./rest";

type Json = Record<string, unknown>;

const isEmpty = (record: object): boolean => Object.keys(record).length === 0;

/** The rows of one request, each with what is not read of the request; nothing where it is not what the game writes */
function rowsOfRequest(request: unknown): ItemRequest[] | undefined {
    if (!isRecord(request)) return undefined;
    const { id, items, ...more } = request;
    const owned = ownedValue(REQUESTED_ITEM, id);
    if (owned === undefined || owned.wrong.length > 0) return undefined;
    const item = owned.value as ItemRequest["item"];
    if (!Object.hasOwn(request, "items")) return [withRest({ item }, more)];
    if (!isRecord(items)) return undefined;
    const { in_inventory, ...more_items } = items;
    if (in_inventory === undefined || Array.isArray(in_inventory) && in_inventory.length === 0) return [withRest({ item }, { ...more, items })];
    if (!Array.isArray(in_inventory)) return undefined;
    const rows = in_inventory.map((place: unknown): ItemRequest | undefined => {
        if (!isRecord(place)) return undefined;
        const { inventory, stack, count, ...more_place } = place;
        if (!Number.isInteger(inventory) || !Number.isInteger(stack) || Object.hasOwn(place, "count") && typeof count !== "number") return undefined;
        const unread = { ...more_items, ...(!isEmpty(more_place) && { in_inventory: [more_place] }) };
        return withRest({ item, inventory: inventory as number, slot: stack as number, ...(count !== undefined && { count: count as number }) },
            { ...more, ...(!isEmpty(unread) && { items: unread }) });
    });
    return rows.every(row => row !== undefined) ? rows : undefined;
}

/** The slot of a request for one module, which `modules` can hold with nothing lost */
function moduleSlotOf({ item, inventory, slot, count = 1, blueprint_rest }: ItemRequest, module_inventory: number | undefined): number | undefined {
    const is_plain = blueprint_rest === undefined && item.blueprint_rest === undefined;
    return is_plain && inventory !== undefined && inventory === module_inventory && count === 1 && slot !== undefined && slot >= 0 && slot < MODULE_SLOT_LIMIT ? slot : undefined;
}

/** The fields of a record for the key `items`, or nothing where it is not what the game writes */
export function storedItems(items: unknown, module_inventory?: number): StoredItems | undefined {
    if (!Array.isArray(items)) return undefined;
    const modules: (StoredModule | undefined)[] = [], item_requests: ItemRequest[] = [];
    for (const request of items) {
        const rows = rowsOfRequest(request);
        if (rows === undefined) return undefined;
        for (const row of rows) {
            const slot = moduleSlotOf(row, module_inventory);
            // a second module in one slot is wrong in the game, and the import says so: both are kept
            if (slot === undefined || modules[slot] !== undefined) item_requests.push(row);
            else modules[slot] = { ...(row.item as StoredModule), ...(row.count !== undefined && { count: 1 }) };
        }
    }
    return {
        ...(modules.length > 0 && { modules: Array.from(modules, held => held ?? null) }),
        // a stated empty list is not the same as none
        ...((item_requests.length > 0 || items.length === 0) && { item_requests }),
    };
}

/** The key `items` for these fields, or nothing where the entity requests none. As in the game, all slots of an item are one request. */
export function writtenItems({ modules, item_requests }: StoredItems, module_inventory?: number): Json[] | undefined {
    const requests: Json[] = [], by_item = new Map<string, Json[]>();
    const rows: ItemRequest[] = (modules ?? []).flatMap((held, slot) => held === null ? []
        : [{ item: { name: held.name, ...(held.quality !== undefined && { quality: held.quality }) }, inventory: module_inventory, slot, count: held.count }]);
    for (const { item, inventory, slot, count, blueprint_rest } of [...rows, ...item_requests ?? []]) {
        const id = writtenValue(REQUESTED_ITEM, item);
        if (slot === undefined) {
            requests.push({ ...blueprint_rest, id });
            continue;
        }
        const { items, ...more } = (blueprint_rest ?? {}) as { items?: Json & { in_inventory?: Json[] } };
        const { in_inventory: [more_place] = [], ...more_items } = items ?? {};
        const key = JSON.stringify([id, more, more_items]);
        const places = by_item.get(key) ?? [];
        if (!by_item.has(key)) {
            by_item.set(key, places);
            requests.push({ ...more, id, items: { ...more_items, in_inventory: places } });
        }
        places.push({ ...more_place, inventory, stack: slot, ...(count !== undefined && { count }) });
    }
    return requests.length > 0 || item_requests !== undefined ? requests : undefined;
}

/** The path of a key in the rest of a request that the row owns */
export function ownedKeyInRequestRest({ item, slot, blueprint_rest = {} }: ItemRequest, path: FieldPath): FieldPath | undefined {
    const in_item = ownedKeyInRest({ ...REQUESTED_ITEM.needed, ...REQUESTED_ITEM.stated }, item, [...path, "item"]);
    if (in_item !== undefined) return in_item;
    const { id, items } = blueprint_rest;
    if (id !== undefined) return [...path, "blueprint_rest", "id"];
    if (items === undefined) return undefined;
    if (!isRecord(items)) return [...path, "blueprint_rest", "items"];
    const { in_inventory } = items;
    if (in_inventory === undefined) return undefined;
    const is_rest = Array.isArray(in_inventory) && (slot === undefined ? in_inventory.length === 0
        : in_inventory.length === 1 && isRecord(in_inventory[0]) && ["inventory", "stack", "count"].every(key => !Object.hasOwn(in_inventory[0], key)));
    return is_rest ? undefined : [...path, "blueprint_rest", "items", "in_inventory"];
}
