import {
    decodedItemRef,
    editInOneStep,
    isActiveRequestSection,
    isItemQuality,
    requestRowStanding,
    sameItem,
    setValues,
    slotFilterRowStanding,
    STATED_PLACES,
    type ItemRef,
    type LayoutEdit,
} from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import { entityKindOf } from '@/utils/layoutSizes';
import { recordsIn, stateEdit, type StatedRecord } from './statements';

/** Enough for any hand; the clock takes a requester chest as always filled. */
const REQUEST_COUNT = 100;

/** Position of a single row inside `request_filters.sections`. */
export interface RequestRowPlace {
    section: number;
    row: number;
}

/** One active normal-quality exact request row that counts for supply, with its place in the record. */
export interface CountedRequestRow {
    place: RequestRowPlace;
    item: ItemRef;
}

/** One active positive-count request row that stops the clock, with its place and details. */
export interface BlockingRequestRow {
    place: RequestRowPlace;
    item: string | null;
    quality: string;
    comparator: string;
    type: string;
    reason: 'inexact' | 'quality';
}

/** All logistic request rows of a chest as the engine classifies them, with each row's exact place. */
export interface ChestRequestRows {
    counted: readonly CountedRequestRow[];
    blocking: readonly BlockingRequestRow[];
    /** True only when truly ignored entries exist (inactive section, multiplier <= 0, or count <= 0). */
    has_ignored: boolean;
}

/** One decodable row in `infinity_settings.filters`, with its exact index in that array. */
export interface InfinityStockRow {
    row: number;
    item: ItemRef;
    count: number;
}

/** One infinity filter row whose stored name or quality is not recognized by the engine and is ignored. */
export interface IgnoredInfinityRow {
    row: number;
    item: string | null;
    quality: string;
    count: number;
}

/** Infinity chest settings read with each filter row's exact place. */
export interface ChestInfinityRows {
    rows: readonly InfinityStockRow[];
    ignored: readonly IgnoredInfinityRow[];
    remove_unfiltered_items: boolean;
}

/** One counted or blocked vehicle inventory slot filter, with its 1-based slot number. */
export interface CountedSlotFilterRow {
    slot: number;
    item: ItemRef;
    blocked: boolean;
}

/** One ignored vehicle slot filter row (non-`=` comparator, unknown/mod quality, or missing/invalid item). */
export interface IgnoredSlotFilterRow {
    slot: number;
    item: string | null;
    quality: string;
    comparator: string;
}

/** Vehicle slot filters as the engine classifies them. */
export interface ChestSlotFilterRows {
    counted: readonly CountedSlotFilterRow[];
    ignored: readonly IgnoredSlotFilterRow[];
}

/** Raw stored texts for fields whose stored quality or item cannot decode to a known game ItemRef/ItemQuality. */
export interface RawRecordDisplay {
    /** Stored entity quality string when not a known game quality (e.g. `quality-unknown` or a mod quality). */
    unknown_quality: string | null;
    /** Stored rocket-silo `recipe_quality` string when not a known game quality. */
    unknown_recipe_quality: string | null;
    /** Stored drill `ore` when its item/quality cannot decode to an `ItemRef`. */
    unknown_ore: { name: string; quality: string } | null;
    /** Stored starting-contents entries whose item/quality cannot decode to an `ItemRef`. */
    unknown_contents: readonly { slot?: number; name: string; quality: string; count: number }[];
}

const recordOf = (build: LayoutBuild, entity_number: number): StatedRecord | undefined =>
    recordsIn(build).find(record => record.entity_number === entity_number);

const vehicleInventoryKey = (prototype: string): 'inventory' | 'trunk_inventory' | null =>
    entityKindOf(prototype) !== 'vehicle' ? null : prototype === 'cargo-wagon' ? 'inventory' : 'trunk_inventory';

/** Reads stored texts that do not decode to known game qualities or item refs so the panel displays them without failing. */
export function rawRecordDisplayOf(build: LayoutBuild, entity_number: number): RawRecordDisplay {
    const record = recordOf(build, entity_number);
    const unknown_quality = record?.quality !== undefined && !isItemQuality(record.quality) ? record.quality : null;
    const unknown_recipe_quality = record?.recipe_quality !== undefined && !isItemQuality(record.recipe_quality) ? record.recipe_quality : null;

    const [ore_field, ore_part] = STATED_PLACES.ore;
    const ore_holder = record?.[ore_field as keyof StatedRecord] as Record<string, unknown> | undefined;
    const raw_ore = (ore_part === undefined ? ore_holder : ore_holder?.[ore_part]) as { name?: string; quality?: string } | null | undefined;
    const unknown_ore = raw_ore != null && decodedItemRef(raw_ore.name, raw_ore.quality) === undefined
        ? { name: String(raw_ore.name ?? ''), quality: String(raw_ore.quality ?? 'normal') }
        : null;

    const [contents_field, contents_part] = STATED_PLACES.contents;
    const contents_holder = record?.[contents_field as keyof StatedRecord] as Record<string, unknown> | undefined;
    const raw_contents = (contents_part === undefined ? contents_holder : contents_holder?.[contents_part]) as
        readonly { slot?: number; item?: { name?: string; quality?: string }; count?: number }[] | null | undefined;
    const unknown_contents = Array.isArray(raw_contents)
        ? raw_contents.flatMap(entry => decodedItemRef(entry.item?.name, entry.item?.quality) === undefined
            ? [{
                ...(entry.slot !== undefined && { slot: entry.slot }),
                name: String(entry.item?.name ?? ''),
                quality: String(entry.item?.quality ?? 'normal'),
                count: Number(entry.count ?? 0),
            }]
            : [])
        : [];

    return { unknown_quality, unknown_recipe_quality, unknown_ore, unknown_contents };
}

/** Reads a chest's logistic requests using the shared engine rule, keeping each row's exact place. */
export function chestRequestRowsOf(
    build: LayoutBuild,
    entity_number: number,
    known_items?: ReadonlySet<string>,
): ChestRequestRows {
    const record = recordOf(build, entity_number);
    const sections = record?.request_filters?.sections ?? [];
    const counted: CountedRequestRow[] = [];
    const blocking: BlockingRequestRow[] = [];
    let has_ignored = false;

    sections.forEach((section, section_index) => {
        if (!isActiveRequestSection(section)) {
            has_ignored = true;
            return;
        }
        (section.filters ?? []).forEach((row, row_index) => {
            const standing = requestRowStanding(
                { item: row.name, type: row.type, quality: row.quality, comparator: row.comparator, count: row.count },
                section,
                known_items,
            );
            if (standing.kind === 'ignored') {
                has_ignored = true;
                return;
            }
            const place: RequestRowPlace = { section: section_index, row: row_index };
            if (standing.kind === 'counts') {
                counted.push({ place, item: standing.item });
            } else {
                blocking.push({
                    place,
                    item: typeof row.name === 'string' && row.name !== '' ? row.name : null,
                    quality: row.quality ?? 'normal',
                    comparator: row.comparator ?? '=',
                    type: row.type ?? 'item',
                    reason: standing.reason,
                });
            }
        });
    });

    return { counted, blocking, has_ignored };
}

export type RequestRowEdit =
    | { kind: 'add'; item: ItemRef }
    | { kind: 'replace'; place: RequestRowPlace; item: ItemRef }
    | { kind: 'remove'; place: RequestRowPlace };

/**
 * Edits one logistic request row by its exact place, leaving every other row, section, index, count,
 * `group`, `multiplier`, and `trash_not_requested` byte for byte unchanged.
 */
export function editRequestRow(entity_number: number, op: RequestRowEdit): LayoutEdit {
    return (build, data, placed) => {
        const record = recordOf(build, entity_number);
        const prev_rf = record?.request_filters ?? {};
        const prev_sections = prev_rf.sections ?? [];
        let next_sections: typeof prev_sections;

        if (op.kind === 'add') {
            const first_active = prev_sections.findIndex(isActiveRequestSection);
            if (first_active >= 0) {
                const section = prev_sections[first_active];
                const existing = section.filters ?? [];
                const next_index = existing.reduce((max, r) => Math.max(max, r.index ?? 0), 0) + 1;
                const added = { index: next_index, name: op.item.name, quality: op.item.quality, comparator: '=', count: REQUEST_COUNT };
                next_sections = prev_sections.map((entry, idx) =>
                    idx === first_active ? { ...entry, filters: [...existing, added] } : entry,
                );
            } else {
                const next_section_index = prev_sections.reduce((max, sec) => Math.max(max, sec.index ?? 0), 0) + 1;
                const added = { index: 1, name: op.item.name, quality: op.item.quality, comparator: '=', count: REQUEST_COUNT };
                next_sections = [...prev_sections, { index: next_section_index, filters: [added] }];
            }
        } else if (op.kind === 'replace') {
            next_sections = prev_sections.map((section, s_idx) => {
                if (s_idx !== op.place.section) return section;
                const filters = (section.filters ?? []).map((row, r_idx) => {
                    if (r_idx !== op.place.row) return row;
                    const updated: Record<string, unknown> = {
                        ...row,
                        name: op.item.name,
                        quality: op.item.quality,
                        comparator: '=',
                    };
                    if (row.type !== undefined && row.type !== 'item') updated.type = 'item';
                    return updated;
                });
                return { ...section, filters };
            });
        } else {
            next_sections = prev_sections.map((section, s_idx) => {
                if (s_idx !== op.place.section) return section;
                return { ...section, filters: (section.filters ?? []).filter((_, r_idx) => r_idx !== op.place.row) };
            });
        }

        return setValues([entity_number], {
            request_filters: { ...prev_rf, sections: next_sections },
        })(build, data, placed);
    };
}

/**
 * Switches a chest to `requester-chest` in one Undo step while preserving every existing saved request row
 * byte for byte, adding `inferred_item` only when it is not already among the active counted requests.
 */
export function switchToRequesterEdit(
    entity_number: number,
    inferred_item: ItemRef | null,
    known_items?: ReadonlySet<string>,
): LayoutEdit {
    return (build, data, placed) => {
        const edits: LayoutEdit[] = [stateEdit([entity_number], { prototype: 'requester-chest' })];
        if (inferred_item !== null && inferred_item.quality === 'normal') {
            const { counted } = chestRequestRowsOf(build, entity_number, known_items);
            if (!counted.some(({ item }) => sameItem(item, inferred_item))) {
                edits.push(editRequestRow(entity_number, { kind: 'add', item: inferred_item }));
            }
        }
        return (edits.length === 1 ? edits[0] : editInOneStep(edits))(build, data, placed);
    };
}

/** Reads an infinity chest's stock rows with each row's exact index in `infinity_settings.filters`, separating undecodable rows. */
export function chestInfinityRowsOf(build: LayoutBuild, entity_number: number): ChestInfinityRows {
    const held = recordOf(build, entity_number)?.infinity_settings;
    const rows: InfinityStockRow[] = [];
    const ignored: IgnoredInfinityRow[] = [];
    (held?.filters ?? []).forEach((entry, row) => {
        const decoded = decodedItemRef(entry.name, entry.quality);
        if (decoded === undefined) {
            ignored.push({
                row,
                item: typeof entry.name === 'string' && entry.name !== '' ? entry.name : null,
                quality: entry.quality ?? 'normal',
                count: entry.count ?? 0,
            });
            return;
        }
        rows.push({ row, item: decoded, count: entry.count ?? 0 });
    });
    return { rows, ignored, remove_unfiltered_items: held?.remove_unfiltered_items === true };
}

export type InfinityRowEdit =
    | { kind: 'add'; item: ItemRef; count: number }
    | { kind: 'replace'; row: number; item: ItemRef; count: number }
    | { kind: 'remove'; row: number }
    | { kind: 'set_remove_unfiltered'; value: boolean };

/**
 * Edits one infinity chest filter row or the removal flag by place, leaving every other row, index,
 * and mode byte for byte unchanged.
 */
export function editInfinityRow(entity_number: number, op: InfinityRowEdit): LayoutEdit {
    return (build, data, placed) => {
        const prev = recordOf(build, entity_number)?.infinity_settings ?? {};
        const prev_filters = prev.filters ?? [];
        let next: Readonly<Record<string, unknown>>;

        if (op.kind === 'add') {
            const next_index = prev_filters.reduce((max, r) => Math.max(max, r.index ?? 0), 0) + 1;
            next = {
                ...prev,
                filters: [...prev_filters, { index: next_index, name: op.item.name, quality: op.item.quality, count: op.count, mode: 'at-least' }],
            };
        } else if (op.kind === 'replace') {
            next = {
                ...prev,
                filters: prev_filters.map((entry, idx) =>
                    idx === op.row ? { ...entry, name: op.item.name, quality: op.item.quality, count: op.count } : entry,
                ),
            };
        } else if (op.kind === 'remove') {
            next = {
                ...prev,
                filters: prev_filters.filter((_, idx) => idx !== op.row),
            };
        } else {
            next = { ...prev, remove_unfiltered_items: op.value };
        }

        return setValues([entity_number], { infinity_settings: next })(build, data, placed);
    };
}

/** Reads a vehicle's inventory slot filters using the shared engine rule, separating ignored rows with their stored text. */
export function chestSlotFilterRowsOf(build: LayoutBuild, entity_number: number): ChestSlotFilterRows {
    const record = recordOf(build, entity_number);
    const key = record === undefined ? null : vehicleInventoryKey(record.prototype);
    const filters = key === null ? [] : (record?.[key]?.filters ?? []);
    const counted: CountedSlotFilterRow[] = [];
    const ignored: IgnoredSlotFilterRow[] = [];

    for (const row of filters) {
        const standing = slotFilterRowStanding({ item: row.name, quality: row.quality, comparator: row.comparator });
        const slot = row.index ?? 0;
        if (standing.kind === 'ignored') {
            ignored.push({
                slot,
                item: typeof row.name === 'string' && row.name !== '' ? row.name : null,
                quality: row.quality ?? 'normal',
                comparator: row.comparator ?? '=',
            });
            continue;
        }
        if (standing.kind === 'blocks') {
            const marker = decodedItemRef(row.name);
            if (marker !== undefined) counted.push({ slot, item: marker, blocked: true });
        } else {
            counted.push({ slot, item: standing.item, blocked: false });
        }
    }

    return { counted, ignored };
}

export interface SlotFilterPatch {
    set?: readonly { slot: number; item: ItemRef }[];
    remove?: readonly number[];
}

/**
 * Edits vehicle inventory slot filters by slot number, leaving every untouched filter (including
 * non-`=` comparators, unknown-quality rows, blocked slots, and red bar) byte for byte unchanged.
 * Removing the last filter leaves `filters: []` rather than clearing the whole inventory field.
 */
export function editSlotFilters(entity_number: number, patch: SlotFilterPatch): LayoutEdit {
    return (build, data, placed) => {
        const record = recordOf(build, entity_number);
        const key = record === undefined ? 'inventory' : (vehicleInventoryKey(record.prototype) ?? 'inventory');
        const prev_inv = record?.[key] ?? {};
        const prev_filters = prev_inv.filters ?? [];
        const set_by_slot = new Map((patch.set ?? []).map(entry => [entry.slot, entry.item]));
        const remove_set = new Set(patch.remove ?? []);
        const written = new Set<number>();

        const next_filters: Record<string, unknown>[] = [];
        for (const row of prev_filters) {
            const slot = row.index ?? 0;
            const replacement = set_by_slot.get(slot);
            if (replacement !== undefined) {
                if (!written.has(slot)) {
                    next_filters.push({ ...row, index: slot, name: replacement.name, quality: replacement.quality, comparator: '=' });
                    written.add(slot);
                }
                continue;
            }
            if (remove_set.has(slot)) continue;
            next_filters.push(row);
        }
        for (const { slot, item } of patch.set ?? []) {
            if (written.has(slot)) continue;
            next_filters.push({ index: slot, name: item.name, quality: item.quality, comparator: '=' });
            written.add(slot);
        }

        return setValues([entity_number], {
            [key]: { ...prev_inv, filters: next_filters },
        })(build, data, placed);
    };
}
