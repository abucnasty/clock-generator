import { capitalized, isItemQuality, sameItem, type EditData, type ItemRef } from 'clock-generator/light';
import type { ChestFormData, SlotContainerFormData, SlotFilterFormData } from '@/utils/configForm/formData';
import { isBlockMarker, shownSlotFilter } from '@/utils/containerSlotFilters';
import { decimalInputToken } from '@/utils/numberText';
import { entityKindOf } from '@/utils/layoutSizes';
import type { BlockingRequestRow, CountedSlotFilterRow } from '../model/chestFilters';
import { rowsOf, type EditorEntity, type EntityOf, type RowRef } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { hasSameFootprintParity } from '../model/prototypeParity';
import { entityRowOf, resolvedFieldOf } from '../model/resolved';

export type ChestEntity = EntityOf<'chest'>;
export type VehicleContentRow = { slot: number; item: ItemRef; count: number };
export type SiloContentRow = { item: ItemRef; count: number };

/** Standard chest prototypes offered in the Type selector (all switchable via setValues). */
export const SWITCHABLE_CHEST_PROTOTYPES: readonly string[] = [
    'wooden-chest',
    'iron-chest',
    'steel-chest',
    'passive-provider-chest',
    'active-provider-chest',
    'storage-chest',
    'buffer-chest',
    'requester-chest',
    'infinity-chest',
    'linked-chest',
    'bottomless-chest',
];

/** Switchable road vehicles (both have prototype type "car"). */
export const SWITCHABLE_VEHICLE_PROTOTYPES: readonly string[] = ['car', 'tank'];

export type ContainerCategory = 'plain' | 'requester' | 'infinity' | 'car' | 'tank' | 'cargo-wagon' | 'rocket-silo';

/** Classifies a `chest`-kind entity by its prototype. */
export function containerCategoryOf(prototype: string): ContainerCategory {
    if (prototype === 'rocket-silo') return 'rocket-silo';
    if (prototype === 'cargo-wagon') return 'cargo-wagon';
    if (prototype === 'car') return 'car';
    if (prototype === 'tank') return 'tank';
    if (prototype === 'infinity-chest') return 'infinity';
    if (prototype === 'requester-chest') return 'requester';
    return 'plain';
}

/** True for cars, tanks, and cargo wagons (slot-based inventories). */
export const isSlotVehicleCategory = (category: ContainerCategory): boolean =>
    category === 'car' || category === 'tank' || category === 'cargo-wagon';

/** Exact slot count of a chest or vehicle from the engine's EditData (null when unavailable). */
export function prototypeSlotCountOf(prototype: string, quality: string | undefined, edit_data: EditData | null): number | null {
    const info = edit_data?.[prototype];
    if (info === undefined) return null;
    if (info.inventory_size_by_quality !== undefined) {
        return info.inventory_size_by_quality[quality ?? 'normal'] ?? info.inventory_size ?? null;
    }
    return info.inventory_size ?? null;
}

/** Active row in the chosen section, falling back to whole-build rows when excluded by a chosen section. */
export function chestRowOf(entity: ChestEntity, facts: Pick<BuildFacts, 'whole_rows' | 'whole_row_index' | 'held_back_rows'>): ChestFormData | null {
    if (entity.row !== null) return entity.row;
    if (facts.whole_row_index !== undefined || facts.held_back_rows !== undefined) {
        return entityRowOf(entity, facts);
    }
    if (entity.id === null || facts.whole_rows === null) return null;
    return facts.whole_rows.chests.find(row => row.id === entity.id) ?? null;
}

/** Converts model `stated.slot_filters` into `SlotFilterFormData[]` for `ContainerFilterGrid`. */
function toGridSlotFilters(filters: ChestEntity['stated']['slot_filters']): SlotFilterFormData[] {
    if (filters === undefined) return [];
    return filters.map(({ slot, item }) =>
        isBlockMarker(item.name) ? { slot, blocked: true, _marker: item.name } : { slot, item },
    );
}

/** Computes the per-slot additions/replacements and removals between the current counted filters and the grid's next filters. */
export function diffSlotFilters(
    before: readonly CountedSlotFilterRow[],
    after: readonly SlotFilterFormData[],
): { set: { slot: number; item: ItemRef }[]; remove: number[] } {
    const before_by_slot = new Map(before.map(row => [row.slot, row.item]));
    const after_by_slot = new Map(after.map(row => [row.slot, shownSlotFilter(row)]));
    const set: { slot: number; item: ItemRef }[] = [];
    for (const [slot, item] of after_by_slot) {
        const prev = before_by_slot.get(slot);
        if (prev === undefined || !sameItem(prev, item)) set.push({ slot, item });
    }
    const remove: number[] = [];
    for (const slot of before_by_slot.keys()) {
        if (!after_by_slot.has(slot)) remove.push(slot);
    }
    return { set, remove };
}

/** Plain-English detail and reason for one blocking logistic request row. */
export function blockingRequestDetails(row: BlockingRequestRow): { detail: string; reason: string } {
    if (row.reason === 'quality') {
        return {
            detail: capitalized(row.quality),
            reason: 'Quality requests are not supported and stop the clock.',
        };
    }
    if (row.comparator !== '=') {
        return {
            detail: `comparator ${row.comparator}`,
            reason: `Inexact comparator (${row.comparator}) stops the clock.`,
        };
    }
    if (row.quality === 'quality-unknown') {
        return {
            detail: 'unknown quality',
            reason: 'Unknown quality stops the clock.',
        };
    }
    if (row.type !== 'item') {
        return {
            detail: row.type,
            reason: `Non-item requests (${row.type}) stop the clock.`,
        };
    }
    if (row.item === null) {
        return {
            detail: 'no item',
            reason: 'A request without an item stops the clock.',
        };
    }
    return {
        detail: 'unknown item',
        reason: 'Unknown item stops the clock.',
    };
}

/** Builds a minimal `SlotContainerFormData` wrapper for `ContainerFilterGrid` from counted slot filters. */
export function slotContainerForGrid(entity: ChestEntity, counted?: readonly CountedSlotFilterRow[]): SlotContainerFormData {
    const type = entity.prototype === 'cargo-wagon' ? 'cargo-wagon' : entity.prototype === 'tank' ? 'tank' : 'car';
    const slot_filters: SlotFilterFormData[] = counted !== undefined
        ? counted.map(({ slot, item, blocked }) => (
            blocked && isBlockMarker(item.name)
                ? { slot, blocked: true, _marker: item.name }
                : blocked ? { slot, blocked: true } : { slot, item }
        ))
        : toGridSlotFilters(entity.stated.slot_filters);
    if (type === 'cargo-wagon') {
        return {
            id: entity.id ?? 0,
            _uuid: entity.key,
            type: 'cargo-wagon',
            quality: entity.quality !== undefined && isItemQuality(entity.quality) ? entity.quality : 'normal',
            slot_filters,
        };
    }
    return { id: entity.id ?? 0, _uuid: entity.key, type, slot_filters };
}

/** Extracts vehicle starting contents (rows with `slot`) from `entity.stated.contents`. */
export function vehicleContentsOf(entity: ChestEntity): readonly VehicleContentRow[] | undefined {
    const contents = entity.stated.contents;
    if (contents === undefined) return undefined;
    return (contents as readonly (VehicleContentRow | SiloContentRow)[]).filter((row): row is VehicleContentRow => 'slot' in row);
}

/** Extracts rocket silo starting contents (rows without `slot`) from `entity.stated.contents`. */
export function siloContentsOf(entity: ChestEntity): readonly SiloContentRow[] | undefined {
    const contents = entity.stated.contents;
    if (contents === undefined) return undefined;
    return (contents as readonly (VehicleContentRow | SiloContentRow)[]).filter((row): row is SiloContentRow => !('slot' in row));
}

export type ParsedWholeNumber =
    | { kind: 'empty' }
    | { kind: 'valid'; value: number }
    | { kind: 'invalid'; message: string };

/** Parses a whole number with optional min and max bounds. */
export function parseWholeNumber(text: string, min: number, max: number | null, unit = 'a whole number'): ParsedWholeNumber {
    const trimmed = text.trim();
    if (trimmed === '') return { kind: 'empty' };
    const token = decimalInputToken(trimmed);
    const value = Number(token);
    if (!/^\d+$/.test(token) || !Number.isSafeInteger(value) || value < min) {
        return { kind: 'invalid', message: `Enter ${unit} of ${min} or more.` };
    }
    if (max !== null && value > max) {
        return { kind: 'invalid', message: `Enter at most ${max}.` };
    }
    return { kind: 'valid', value };
}

/** Parses a decimal number for silo speed (> 0) or productivity (>= 0). */
export function parseDecimalNumber(text: string, min: number, strict_min: boolean): ParsedWholeNumber {
    const trimmed = text.trim();
    if (trimmed === '') return { kind: 'empty' };
    const token = decimalInputToken(trimmed);
    if (!/^-?\d+(?:\.\d+)?$/.test(token)) {
        return { kind: 'invalid', message: 'Enter a number.' };
    }
    const value = Number(token);
    if (!Number.isFinite(value) || (strict_min ? value <= min : value < min)) {
        return { kind: 'invalid', message: strict_min ? `Enter a number above ${min}.` : `Enter ${min} or more.` };
    }
    return { kind: 'valid', value };
}

export interface VehicleContentContext {
    max_slots: number | null;
    /** Active red-bar slot limit on a cargo wagon (undefined on car/tank or when unset). */
    red_bar?: number;
    slot_filters: readonly { slot: number; item: ItemRef }[];
    stack_sizes: Readonly<Record<string, number>>;
    itemLabel: (item: ItemRef) => string;
}

/**
 * Checks whether a single vehicle content row fits the container's slot limit, stack size, duplicate slots, and slot filters.
 * Returns a plain-English reason when invalid, or null when valid.
 */
export function vehicleContentProblem(
    row: { slot: number; item: ItemRef | null; count: number },
    other_rows: readonly VehicleContentRow[],
    ctx: VehicleContentContext,
): string | null {
    if (!Number.isSafeInteger(row.slot) || row.slot < 1) return 'Enter a slot of 1 or more.';
    if (ctx.max_slots !== null && row.slot > ctx.max_slots) {
        return `Slot ${row.slot} is past this container's ${ctx.max_slots} slots.`;
    }
    if (ctx.red_bar !== undefined && row.slot > ctx.red_bar) {
        return `Slot ${row.slot} is behind the slot limit (${ctx.red_bar}) and cannot hold items.`;
    }
    if (other_rows.some(other => other.slot === row.slot)) {
        return `Slot ${row.slot} already has starting contents.`;
    }
    if (row.item === null) return 'Choose an item.';
    if (!Number.isSafeInteger(row.count) || row.count < 1) return 'Enter a count of 1 or more.';
    const stack = ctx.stack_sizes[row.item.name];
    if (stack !== undefined && row.count > stack) {
        return `At most ${stack} fit in one slot (1 stack).`;
    }
    const filter = ctx.slot_filters.find(entry => entry.slot === row.slot);
    if (filter !== undefined) {
        if (isBlockMarker(filter.item.name)) {
            return `Slot ${row.slot} is blocked and cannot hold items.`;
        }
        if (!sameItem(filter.item, row.item)) {
            return `Slot ${row.slot} is filtered to ${ctx.itemLabel(filter.item)}.`;
        }
    }
    return null;
}

/** Picks the first usable slot (not occupied by contents, not blocked, not behind red bar) for adding a new vehicle content row. */
export function nextAvailableVehicleSlot(
    existing: readonly VehicleContentRow[],
    ctx: Pick<VehicleContentContext, 'max_slots' | 'red_bar' | 'slot_filters'>,
): number {
    const limit = Math.min(ctx.max_slots ?? 80, ctx.red_bar ?? Infinity);
    const taken = new Set(existing.map(row => row.slot));
    const blocked = new Set(ctx.slot_filters.filter(filter => isBlockMarker(filter.item.name)).map(filter => filter.slot));
    for (let slot = 1; slot <= limit; slot++) {
        if (!taken.has(slot) && !blocked.has(slot)) return slot;
    }
    return Math.max(1, ...existing.map(row => row.slot)) + 1;
}

/** Unused stated fields on a chest/vehicle/silo (both from engine `facts.unused` and prototype-mismatched blueprint settings). */
export function unusedChestFieldsOf(entity: ChestEntity, facts: BuildFacts): {
    slot_limit: boolean;
    requests: boolean;
    infinity: boolean;
    contents: boolean;
    remove_cargo: boolean;
    crafting_speed: boolean;
    productivity: boolean;
} {
    const category = containerCategoryOf(entity.prototype);
    const row = chestRowOf(entity, facts);
    const is_supplying_requester = category === 'requester' && row?.type === 'infinity-chest';
    return {
        slot_limit: entity.stated.slot_limit !== undefined && (category === 'car' || category === 'tank' || category === 'infinity' || is_supplying_requester),
        requests: entity.stated.requests !== undefined && category !== 'requester',
        infinity: entity.stated.infinity !== undefined && category !== 'infinity',
        contents: entity.stated.contents !== undefined && resolvedFieldOf(entity, facts, 'contents').state === 'unused',
        remove_cargo: entity.stated.remove_cargo !== undefined && resolvedFieldOf(entity, facts, 'remove_cargo').state === 'unused',
        crafting_speed: entity.stated.crafting_speed !== undefined && resolvedFieldOf(entity, facts, 'crafting_speed').state === 'unused',
        productivity: entity.stated.productivity !== undefined && resolvedFieldOf(entity, facts, 'productivity').state === 'unused',
    };
}

/** Filters on a cargo wagon that sit behind the red bar (`slot > slot_limit`) or outside the wagon's slots. */
export function nonCountedSlotFiltersOf(entity: ChestEntity, max_slots: number | null): {
    outside: readonly { slot: number; item: ItemRef }[];
    behind_limit: readonly { slot: number; item: ItemRef }[];
} {
    const filters = entity.stated.slot_filters ?? [];
    const outside = max_slots === null ? [] : filters.filter(filter => filter.slot < 1 || filter.slot > max_slots || !Number.isInteger(filter.slot));
    const red_bar = entity.prototype === 'cargo-wagon' ? entity.stated.slot_limit : undefined;
    const behind_limit = red_bar === undefined ? [] : filters.filter(filter =>
        Number.isInteger(filter.slot) && filter.slot > red_bar && (max_slots === null || filter.slot <= max_slots),
    );
    return { outside, behind_limit };
}

export interface ChestConnections {
    /** Inserters dropping items into this container. */
    incoming_inserters: readonly RowRef[];
    /** Mining drills dropping ore directly into this container. */
    incoming_drills: readonly RowRef[];
    /** Recyclers / machines with `result_target` pointing into this container. */
    incoming_machines: readonly RowRef[];
    /** Inserters taking items out of this container. */
    outgoing_inserters: readonly RowRef[];
}

/** Collects connected incoming and outgoing entities for a chest/vehicle/silo from the read rows (with whole-build fallback). */
export function chestConnectionsOf(
    entity: ChestEntity,
    entities: readonly EditorEntity[],
    facts: Pick<BuildFacts, 'whole_rows'>,
): ChestConnections {
    const empty: ChestConnections = { incoming_inserters: [], incoming_drills: [], incoming_machines: [], outgoing_inserters: [] };
    if (entity.id === null) return empty;
    const read_rows = entity.row !== null ? rowsOf(entities) : facts.whole_rows;
    if (read_rows === null) return empty;
    const id = entity.id;
    const incoming_inserters = read_rows.inserters
        .filter(row => row.sink.type === 'chest' && row.sink.id === id)
        .map(row => ({ type: 'inserter', id: row.id }));
    const outgoing_inserters = read_rows.inserters
        .filter(row => row.source.type === 'chest' && row.source.id === id)
        .map(row => ({ type: 'inserter', id: row.id }));
    const incoming_drills = read_rows.drills
        .filter(row => row.target.type === 'chest' && row.target.id === id)
        .map(row => ({ type: 'drill', id: row.id }));
    const incoming_machines = read_rows.machines
        .filter(row => row.result_target?.type === 'chest' && row.result_target.id === id)
        .map(row => ({ type: 'machine', id: row.id }));
    return { incoming_inserters, incoming_drills, incoming_machines, outgoing_inserters };
}

/** Chest prototypes that share tile width and height parity with `prototype` in `edit_data`, or `null` if only one exists. */
export function switchableChestTypesOf(prototype: string, edit_data: EditData | null): readonly string[] | null {
    const matching = SWITCHABLE_CHEST_PROTOTYPES.filter(option => hasSameFootprintParity(prototype, option, edit_data));
    const list = matching.includes(prototype) ? matching : [prototype, ...matching];
    return list.length > 1 ? list : null;
}

/** True when a chest prototype can be switched to `requester-chest` while staying grid-aligned. */
export const canSwitchToRequester = (prototype: string, edit_data: EditData | null): boolean =>
    entityKindOf(prototype) === 'chest'
    && prototype !== 'requester-chest'
    && prototype !== 'infinity-chest'
    && hasSameFootprintParity(prototype, 'requester-chest', edit_data);

/** True when a chest prototype can be switched to `infinity-chest` while staying grid-aligned. */
export const canSwitchToInfinity = (prototype: string, edit_data: EditData | null): boolean =>
    entityKindOf(prototype) === 'chest'
    && prototype !== 'infinity-chest'
    && hasSameFootprintParity(prototype, 'infinity-chest', edit_data);
