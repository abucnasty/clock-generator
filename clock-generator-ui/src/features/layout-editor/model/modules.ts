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

type RecordWithItems = StatedRecord & {
    modules?: readonly (RawStoredModule | null)[];
    item_requests?: readonly RawItemRequest[];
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
    /** True when `speeds.ts` counts this request as module(s) for this entity. */
    counted: boolean;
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
    const unusual_requests: UnusualModuleRequest[] = [];
    const slot_requests = new Map<number, UnusualModuleRequest[]>();

    raw_requests.forEach((req, index) => {
        const name = req.item.name;
        const quality = req.item.quality ?? 'normal';
        const count = req.count ?? 1;
        const is_module = all_modules.size > 0 ? all_modules.has(name) : allowed_set.has(name);
        const wrong_inv = module_inventory !== undefined && req.inventory !== module_inventory;
        // On a rocket silo, speeds.ts reads module requests from any inventory (`inventory === null`).
        const counted = is_module && (is_silo || !wrong_inv);

        // Non-module items in another inventory (e.g. fuel in inventory 1) are not module requests.
        if (!is_module && wrong_inv) return;

        const reasons: UnusualRequestReason[] = [];
        if (wrong_inv && req.inventory !== undefined) reasons.push('wrong-inventory');
        if (!is_module) reasons.push('not-a-module');
        if (req.slot === undefined) {
            reasons.push('no-slot');
        } else if (req.slot < 0 || req.slot >= slot_count) {
            reasons.push('slot-beyond-limit');
        } else if (!wrong_inv && stored[req.slot] !== null && stored[req.slot] !== undefined) {
            reasons.push('duplicate-slot');
        }
        if (count > 1) reasons.push('count-above-one');
        else if (!Number.isInteger(count) || count <= 0) reasons.push('count-invalid');
        if (req.blueprint_rest !== undefined) reasons.push('extra-keys');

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
