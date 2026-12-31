import {
    beaconReceiverKind,
    decodedItemRef,
    isItemQuality,
    itemRequestPlaceOf,
    moduleSlotsOfPrototype,
    removeItemRequest,
    setModuleSlots,
    storedModulePlaceOf,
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
    | 'extra-keys';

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
    reasons: readonly UnusualRequestReason[];
}

export interface SlotEntrySummary {
    name: string;
    quality: string;
    count: number;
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
    /** All entries (stored + module-inventory requests) targeting this exact slot. */
    entries: readonly SlotEntrySummary[];
    /** True when this slot holds two or more entries, or one entry with count above 1. */
    has_multiple: boolean;
    /** Unusual reasons belonging directly to entries placed in this real slot (not listed separately). */
    slot_reasons: readonly UnusualRequestReason[];
}

export interface EntityModulesInfo {
    /** Number of module slots from game data (including beacon quality bonus when applicable). */
    slot_count: number;
    /** Allowed module prototype names from game data. */
    allowed_modules: readonly string[];
    /** True when `blueprint_rest.items` holds malformed/unread item requests that must not be overwritten. */
    has_raw_blueprint_items: boolean;
    /** True when any module or module request on the record is unusual (so per-slot/per-request counting words are omitted). */
    has_unusual: boolean;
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

/** Whether a beacon can change this entity (machines, drills and silos, by the engine's own rule). */
export const isBeaconReceiver = (edit_data: EditData | null, entity: { prototype: string }): boolean =>
    edit_data !== null && beaconReceiverKind(edit_data[entity.prototype]?.type, entity.prototype) !== undefined;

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
    const has_raw_blueprint_items = record.blueprint_rest !== undefined && Object.hasOwn(record.blueprint_rest, 'items');

    const stored: readonly (RawStoredModule | null)[] = record.modules ?? [];
    const buildEntry = (
        slot: number,
        entry: RawStoredModule | null,
        out_of_range: boolean,
        explicit_request = false,
    ): EntityModuleSlot => {
        if (entry === null) {
            return {
                slot,
                item: null,
                raw: null,
                unknown_module: false,
                unknown_quality: false,
                explicit_count: false,
                out_of_range,
                entries: [],
                has_multiple: false,
                slot_reasons: [],
            };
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
            explicit_count: entry.count !== undefined || explicit_request,
            out_of_range,
            entries: [{ name: entry.name, quality, count: entry.count ?? 1 }],
            has_multiple: false,
            slot_reasons: [],
        };
    };

    const slots: EntityModuleSlot[] = Array.from({ length: slot_count }, (_, slot) => buildEntry(slot, stored[slot] ?? null, false));
    const extra_slots: EntityModuleSlot[] = [];
    stored.forEach((entry, slot) => {
        if (entry === null || entry === undefined) return;
        if (storedModulePlaceOf(slot, slot_count).kind === 'extra-module') {
            extra_slots.push(buildEntry(slot, entry, true));
        }
    });

    const raw_requests = record.item_requests ?? [];

    // Partition every entry via the engine's `itemRequestPlaceOf` so each entry belongs to exactly one place.
    const slot_entries: SlotEntrySummary[][] = Array.from({ length: slot_count }, (_, slot) => {
        const entry = stored[slot] ?? null;
        return entry === null ? [] : [{ name: entry.name, quality: entry.quality ?? 'normal', count: entry.count ?? 1 }];
    });
    const slot_reasons: Set<UnusualRequestReason>[] = Array.from({ length: slot_count }, () => new Set());
    const unusual_requests: UnusualModuleRequest[] = [];

    const request_count_by_slot = new Map<number, number>();
    for (const req of raw_requests) {
        const place = itemRequestPlaceOf(req, module_inventory, slot_count);
        if (place.kind !== 'slot') continue;
        request_count_by_slot.set(place.slot, (request_count_by_slot.get(place.slot) ?? 0) + 1);
        slot_entries[place.slot].push({ name: req.item.name, quality: req.item.quality ?? 'normal', count: req.count ?? 1 });
    }

    let has_slot_unusual = false;

    raw_requests.forEach((req, index) => {
        const name = req.item.name;
        const quality = req.item.quality ?? 'normal';
        const count = req.count ?? 1;
        const is_module = all_modules.size > 0 ? all_modules.has(name) : allowed_set.has(name);
        const wrong_inv = module_inventory !== undefined && req.inventory !== module_inventory;
        const has_slot = req.slot !== undefined && req.inventory !== undefined;
        const place = itemRequestPlaceOf(req, module_inventory, slot_count);

        // Non-module items in another inventory (e.g. fuel in inventory 1) are not module requests.
        if (!is_module && wrong_inv) return;

        const reasons: UnusualRequestReason[] = [];
        if (wrong_inv && req.inventory !== undefined) reasons.push('wrong-inventory');
        if (!is_module) reasons.push('not-a-module');
        if (!has_slot) {
            reasons.push('no-slot');
        } else if (place.kind !== 'slot' && !wrong_inv) {
            reasons.push('slot-beyond-limit');
        } else if (place.kind === 'slot' && ((stored[place.slot] !== null && stored[place.slot] !== undefined) || (request_count_by_slot.get(place.slot) ?? 0) > 1)) {
            reasons.push('duplicate-slot');
        }
        if (count > 1) reasons.push('count-above-one');
        else if (!Number.isInteger(count) || count <= 0) reasons.push('count-invalid');
        if (req.blueprint_rest !== undefined) reasons.push('extra-keys');

        if (place.kind === 'slot') {
            if (reasons.length === 0) {
                // Single regular request left in `item_requests` belongs in this real slot.
                slots[place.slot] = buildEntry(place.slot, { name, quality, count: 1 }, false, true);
            } else {
                has_slot_unusual = true;
                for (const reason of reasons) slot_reasons[place.slot].add(reason);
                if (slots[place.slot].raw === null && slot_entries[place.slot].length === 1 && count === 1) {
                    slots[place.slot] = buildEntry(place.slot, { name, quality, count: 1 }, false, true);
                }
            }
            return;
        }

        unusual_requests.push({
            index,
            name,
            quality,
            ...(req.inventory !== undefined && { inventory: req.inventory }),
            ...(req.slot !== undefined && { slot: req.slot }),
            count,
            item: isItemQuality(quality) ? (decodedItemRef(name, quality) ?? null) : null,
            is_module,
            reasons,
        });
    });

    const final_slots = slots.map((slot, index) => {
        const entries = slot_entries[index];
        const has_multiple = entries.length > 1 || entries.some(entry => entry.count > 1);
        return { ...slot, entries, has_multiple, slot_reasons: [...slot_reasons[index]] };
    });

    return {
        slot_count,
        allowed_modules,
        has_raw_blueprint_items,
        has_unusual: has_slot_unusual || extra_slots.length > 0 || unusual_requests.length > 0,
        slots: final_slots,
        extra_slots,
        unusual_requests,
    };
}

/**
 * Updates one module slot on one entity via `setModuleSlots`. For a real slot (`0 <= slot < slot_count`), replaces or
 * clears both `modules[slot]` and every `item_requests` entry belonging to that slot. For an extra stored slot
 * (`slot >= slot_count`), clears only `modules[slot]`, leaving separately listed out-of-range requests untouched.
 */
export const editModuleSlot = (entity_number: number, slot: number, module: ItemRef | null): LayoutEdit =>
    setModuleSlots([entity_number], [{ slot, module }]);

/** Fills all real slots `0 .. slot_count - 1` of one entity with one module in a single Undo step, replacing entries belonging to those slots. */
export const fillModuleSlots = (entity_number: number, slot_count: number, module: ItemRef): LayoutEdit =>
    setModuleSlots([entity_number], Array.from({ length: slot_count }, (_, slot) => ({ slot, module })));

/** Removes a single `item_requests` entry belonging to its own unusual line, leaving every real slot and other request untouched. */
export const removeEntityItemRequest = (entity_number: number, index: number): LayoutEdit =>
    removeItemRequest(entity_number, index);
