import {
    decodedItemRef,
    isItemQuality,
    moduleSlotsOfPrototype,
    removeItemRequest,
    setModuleSlots,
    type EditData,
    type ItemRef,
    type LayoutEdit,
} from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import { moduleSlotsOf } from '@/utils/layoutSizes';
import { recordsIn, type StatedRecord } from './statements';

/** Raw module entry as stored in `record.modules`. */
interface RawStoredModule {
    name: string;
    quality?: string;
    count?: number;
}

/** Raw item request entry as stored in `record.item_requests`. */
interface RawItemRequest {
    item: { name: string; quality?: string };
    inventory?: number;
    slot?: number;
    count?: number;
    blueprint_rest?: Record<string, unknown>;
}

type RecordWithItems = Omit<StatedRecord, 'modules'> & {
    modules?: readonly (RawStoredModule | null)[];
    item_requests?: readonly RawItemRequest[];
    blueprint_rest?: Readonly<Record<string, unknown>>;
};

export type UnusualRequestReason =
    | 'wrong-inventory'
    | 'duplicate-slot'
    | 'count-above-one'
    | 'count-invalid'
    | 'slot-beyond-limit'
    | 'no-slot'
    | 'not-a-module'
    | 'extra-keys'
    | 'slots-full';

export interface UnusualModuleRequest {
    /** Index inside `record.item_requests` (passed to `removeEntityItemRequest`). */
    index: number;
    name: string;
    quality: string;
    inventory?: number;
    slot?: number;
    count: number;
    /** Known decodable `ItemRef`, or null if quality is unknown. */
    item: ItemRef | null;
    /** True when the item name is a module in the game data. */
    is_module: boolean;
    /** True when `decode.ts` + `speeds.ts` count at least one copy of this request. */
    counted: boolean;
    /** Exact number of copies from this request that fit within `slot_count`. */
    counted_count: number;
    reasons: readonly UnusualRequestReason[];
}

export interface EntityModuleSlot {
    /** Zero-based slot index. */
    slot: number;
    /** Known module ref when both name and quality are recognized and allowed; null otherwise. */
    item: ItemRef | null;
    /** Raw stored entry when the slot is non-empty. */
    raw: { name: string; quality: string; count?: number } | null;
    /** True when `raw.name` is not allowed by this prototype (or unknown to game data). */
    unknown_module: boolean;
    /** True when `raw.quality` is not a known game quality. */
    unknown_quality: boolean;
    /** True when stored with explicit `count: 1` (requested in blueprint). */
    explicit_count: boolean;
    /** True when this slot is beyond the entity's current `slot_count`. */
    out_of_range: boolean;
    /** Counted/unusual `item_requests` targeting this exact slot in the module inventory. */
    requests: readonly UnusualModuleRequest[];
}

export interface EntityModulesInfo {
    /** Number of module slots from game data (including beacon quality bonus when applicable). */
    slot_count: number;
    /** Allowed module prototype names from game data. */
    allowed_modules: readonly string[];
    /** True when `blueprint_rest.items` holds malformed/unread item requests that must not be overwritten. */
    has_raw_blueprint_items: boolean;
    /** One entry per valid slot `0 .. slot_count - 1`. */
    slots: readonly EntityModuleSlot[];
    /** Any stored non-null entries at `slot >= slot_count` so they are never hidden or dropped. */
    extra_slots: readonly EntityModuleSlot[];
    /** Unusual `item_requests` on this entity (wrong inventory, count > 1, duplicate slot, out-of-range slot, no slot, extra keys). */
    unusual_requests: readonly UnusualModuleRequest[];
}

const recordOf = (build: LayoutBuild, entity_number: number): RecordWithItems | undefined =>
    recordsIn(build).find(record => record.entity_number === entity_number) as RecordWithItems | undefined;

/** All known module prototype names from `edit_data`. */
export function knownModulesOf(edit_data: EditData | null): ReadonlySet<string> {
    const names = new Set<string>();
    if (edit_data === null) return names;
    for (const row of Object.values(edit_data)) {
        for (const name of row.modules ?? []) names.add(name);
    }
    return names;
}

/** Beacon prototype names known to `edit_data`. */
export function beaconPrototypesOf(edit_data: EditData | null): readonly string[] {
    if (edit_data === null) return ['beacon'];
    const found = Object.entries(edit_data).filter(([, row]) => row.type === 'beacon').map(([name]) => name);
    return found.length > 0 ? found : ['beacon'];
}

/** Builds a full module-slot view of one entity directly from the open build and `edit_data`. */
export function entityModulesOf(
    build: LayoutBuild,
    entity_number: number,
    edit_data: EditData | null,
    known_modules?: ReadonlySet<string>,
): EntityModulesInfo | null {
    const record = recordOf(build, entity_number);
    if (record === undefined) return null;
    const proto = edit_data?.[record.prototype];
    const slot_count = proto !== undefined ? moduleSlotsOfPrototype(proto, record.quality) : moduleSlotsOf(record.prototype);
    const allowed_modules = proto?.modules ?? [];
    const allowed_set = new Set(allowed_modules);
    const module_inventory = proto?.module_inventory;
    const all_modules = known_modules ?? knownModulesOf(edit_data);
    const is_silo = record.prototype === 'rocket-silo';
    const has_raw_blueprint_items = record.blueprint_rest !== undefined && Object.hasOwn(record.blueprint_rest, 'items');

    const stored = record.modules ?? [];
    const makeSlot = (slot: number, out_of_range: boolean): EntityModuleSlot => {
        const entry = stored[slot] ?? null;
        if (entry === null) {
            return { slot, item: null, raw: null, unknown_module: false, unknown_quality: false, explicit_count: false, out_of_range, requests: [] };
        }
        const quality = entry.quality ?? 'normal';
        const unknown_quality = !isItemQuality(quality);
        const unknown_module = proto !== undefined ? !allowed_set.has(entry.name) : false;
        const decoded = unknown_quality || unknown_module ? null : (decodedItemRef(entry.name, quality) ?? null);
        return {
            slot,
            item: decoded,
            raw: { name: entry.name, quality, ...(entry.count !== undefined && { count: entry.count }) },
            unknown_module,
            unknown_quality,
            explicit_count: entry.count !== undefined,
            out_of_range,
            requests: [],
        };
    };

    const slots: EntityModuleSlot[] = Array.from({ length: slot_count }, (_, slot) => makeSlot(slot, false));
    const extra_slots: EntityModuleSlot[] = [];
    for (let slot = slot_count; slot < stored.length; slot += 1) {
        if (stored[slot] !== null && stored[slot] !== undefined) {
            extra_slots.push(makeSlot(slot, true));
        }
    }

    const raw_requests = record.item_requests ?? [];

    // Mirror decode.ts:90-101 sort order and speeds.ts:modulesOf capacity cap so counted status always agrees with the read.
    const queue: { source: 'slot' | 'request'; index: number; inventory: number; stack: number; name: string; count: number; is_module: boolean }[] = [];
    if (module_inventory !== undefined) {
        stored.forEach((entry, slot) => {
            if (entry === null || entry === undefined) return;
            const is_module = all_modules.size > 0 ? all_modules.has(entry.name) : allowed_set.has(entry.name);
            queue.push({ source: 'slot', index: slot, inventory: module_inventory, stack: slot, name: entry.name, count: 1, is_module });
        });
    }
    raw_requests.forEach((req, index) => {
        if (req.slot === undefined || req.inventory === undefined) return;
        const is_module = all_modules.size > 0 ? all_modules.has(req.item.name) : allowed_set.has(req.item.name);
        const raw_count = req.count ?? 1;
        const count = Number.isInteger(raw_count) && raw_count > 0 ? raw_count : 1;
        queue.push({ source: 'request', index, inventory: req.inventory, stack: req.slot, name: req.item.name, count, is_module });
    });
    queue.sort((a, b) => (a.inventory - b.inventory) || (a.stack - b.stack) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    let remaining_slots = slot_count;
    const counted_by_request = new Map<number, number>();
    for (const entry of queue) {
        if (!is_silo && (module_inventory === undefined || entry.inventory !== module_inventory)) continue;
        if (!entry.is_module) continue;
        if (remaining_slots <= 0) continue;
        const used = Math.min(remaining_slots, entry.count);
        remaining_slots -= used;
        if (entry.source === 'request') counted_by_request.set(entry.index, used);
    }

    const unusual_requests: UnusualModuleRequest[] = [];
    const slot_requests = new Map<number, UnusualModuleRequest[]>();

    raw_requests.forEach((req, index) => {
        const name = req.item.name;
        const quality = req.item.quality ?? 'normal';
        const count = req.count ?? 1;
        const is_module = all_modules.size > 0 ? all_modules.has(name) : allowed_set.has(name);
        const wrong_inv = module_inventory !== undefined && req.inventory !== module_inventory;
        const has_slot = req.slot !== undefined && req.inventory !== undefined;
        const counted_count = has_slot ? (counted_by_request.get(index) ?? 0) : 0;
        const counted = counted_count > 0;

        // Non-module items in another inventory (e.g. fuel in inventory 1) are not module requests.
        if (!is_module && wrong_inv) return;

        const reasons: UnusualRequestReason[] = [];
        if (wrong_inv && req.inventory !== undefined) reasons.push('wrong-inventory');
        if (!is_module) reasons.push('not-a-module');
        if (!has_slot) {
            reasons.push('no-slot');
        } else if (req.slot! < 0 || req.slot! >= slot_count) {
            reasons.push('slot-beyond-limit');
        } else if (!wrong_inv && stored[req.slot!] !== null && stored[req.slot!] !== undefined) {
            reasons.push('duplicate-slot');
        }
        if (count > 1) reasons.push('count-above-one');
        else if (!Number.isInteger(count) || count <= 0) reasons.push('count-invalid');
        if (req.blueprint_rest !== undefined) reasons.push('extra-keys');
        if (has_slot && is_module && (is_silo || !wrong_inv) && counted_count === 0) reasons.push('slots-full');

        const parsed: UnusualModuleRequest = {
            index,
            name,
            quality,
            ...(req.inventory !== undefined && { inventory: req.inventory }),
            ...(req.slot !== undefined && { slot: req.slot }),
            count,
            item: isItemQuality(quality) ? (decodedItemRef(name, quality) ?? null) : null,
            is_module,
            counted,
            counted_count,
            reasons,
        };
        unusual_requests.push(parsed);
        if (counted && req.slot !== undefined && req.slot >= 0 && req.slot < slot_count) {
            const list = slot_requests.get(req.slot) ?? [];
            list.push(parsed);
            slot_requests.set(req.slot, list);
        }
    });

    const slots_with_requests = slots.map(entry => {
        const attached = slot_requests.get(entry.slot);
        return attached === undefined ? entry : { ...entry, requests: attached };
    });

    return {
        slot_count,
        allowed_modules,
        has_raw_blueprint_items,
        slots: slots_with_requests,
        extra_slots,
        unusual_requests,
    };
}

/** Updates one module slot on one entity, leaving every other slot and all `item_requests` untouched. */
export const editModuleSlot = (entity_number: number, slot: number, module: ItemRef | null): LayoutEdit =>
    setModuleSlots([entity_number], [{ slot, module }]);

/** Fills all valid slots `0 .. slot_count - 1` of one entity with one module in a single Undo step. */
export const fillModuleSlots = (entity_number: number, slot_count: number, module: ItemRef): LayoutEdit =>
    setModuleSlots([entity_number], Array.from({ length: slot_count }, (_, slot) => ({ slot, module })));

/** Removes a single `item_requests` entry by its index, leaving every other request and module slot untouched. */
export const removeEntityItemRequest = (entity_number: number, index: number): LayoutEdit =>
    removeItemRequest(entity_number, index);
