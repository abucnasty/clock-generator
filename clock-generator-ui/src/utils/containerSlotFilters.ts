import { BLOCKED_SLOT_MARKERS, itemRef, type ItemRef } from 'clock-generator/light';
import type { BlockedSlotMarker, QualityName, SlotContainerFormData, SlotFilterFormData } from './configForm/formData';

/** The supported inventories from the game data; checked against the engine at every quality in tests. */
const WAGON_SLOTS: Record<QualityName, number> = { normal: 40, uncommon: 50, rare: 60, epic: 70, legendary: 100 };

export function containerSlotCount(chest: Pick<SlotContainerFormData, 'type'> & { quality?: QualityName }): number {
    return chest.type === 'cargo-wagon' ? WAGON_SLOTS[chest.quality ?? 'normal'] : 80;
}

export function isBlockMarker(item: string | null | undefined): item is BlockedSlotMarker {
    return (BLOCKED_SLOT_MARKERS as readonly (string | null | undefined)[]).includes(item);
}

/** A slot filtered to an item, or blocked when the item is a marker: the config's `blocked: true`, the marker kept for the grid */
function slotFilterOf(slot: number, item: ItemRef): SlotFilterFormData {
    return isBlockMarker(item.name) ? { slot, blocked: true, _marker: item.name } : { slot, item };
}

/** What a slot's filter shows: its item, or the marker painted on a blocked slot (No item when not known) */
export function shownSlotFilter(filter: SlotFilterFormData): ItemRef {
    return filter.blocked ? itemRef(filter._marker ?? BLOCKED_SLOT_MARKERS[0]) : filter.item;
}

/** A brush stroke changes only the chosen slots, keeping contents and other filters untouched. */
export function paintSlotFilters(filters: readonly SlotFilterFormData[], slots: readonly number[], item: ItemRef | null): SlotFilterFormData[] {
    const chosen = new Set(slots);
    return [...filters.filter(filter => !chosen.has(filter.slot)), ...(item ? [...chosen].map(slot => slotFilterOf(slot, item)) : [])]
        .sort((a, b) => a.slot - b.slot);
}

export function slotRange(from: number, to: number): number[] {
    const first = Math.min(from, to);
    return Array.from({ length: Math.abs(to - from) + 1 }, (_, index) => first + index);
}

/** The filters that hold for an inventory of `count` slots: on one of its slots, and blocked or with an item */
export function filtersInside(filters: readonly SlotFilterFormData[], count: number): SlotFilterFormData[] {
    return filters.filter(filter => Number.isInteger(filter.slot) && filter.slot >= 1 && filter.slot <= count && (filter.blocked || filter.item !== null));
}

/** The filters without the blocked slots past the last of `count`, which a smaller inventory leaves out. A filter with an item stays, for the user to remove. */
export function withoutBlockedPast(filters: SlotFilterFormData[], count: number): SlotFilterFormData[] {
    return filters.filter(filter => !filter.blocked || filter.slot <= count);
}

/** The filters of an inventory of `count` slots, with the blocked slots past its last one that `before` had */
export function withBlockedPast(filters: SlotFilterFormData[] | undefined, count: number, before: readonly SlotFilterFormData[]): SlotFilterFormData[] | undefined {
    const own = new Set(filters?.map(filter => filter.slot));
    const past = before.filter(filter => filter.blocked && filter.slot > count && !own.has(filter.slot));
    return past.length > 0 ? [...filters ?? [], ...past].sort((a, b) => a.slot - b.slot) : filters;
}

/**
 * The slot filters of a wagon that goes from `from` to `to` slots. A wagon whose last slot is blocked ends in blocked slots,
 * as one limited with the red bar does: new slots without a filter of their own are blocked like that slot, and blocked
 * slots past a smaller wagon's last one go, as they come back when it grows again. Any other wagon keeps its filters as they are.
 */
export function resizedSlotFilters(filters: SlotFilterFormData[], from: number, to: number): SlotFilterFormData[] {
    const blockAt = (rows: SlotFilterFormData[], slot: number) => rows.find(filter => filter.slot === slot && filter.blocked);
    const last = blockAt(filters, from);
    let resized = filters;
    if (last && to > from) {
        const own = new Set(filtersInside(filters, to).map(filter => filter.slot));
        const added = slotRange(from + 1, to).filter(slot => !own.has(slot));
        resized = [...paintSlotFilters(filters, added, null), ...added.map(slot => ({ ...last, slot }))].sort((a, b) => a.slot - b.slot);
    }
    return blockAt(resized, to) ? withoutBlockedPast(resized, to) : resized;
}

/** The slots of an inventory: filtered to an item, blocked, and free (unfiltered, taking any item); slots past its last are not counted */
interface SlotCounts { filtered: number; blocked: number; free: number }

export function slotCounts(filters: readonly SlotFilterFormData[], count: number): SlotCounts {
    const inside = new Map(filtersInside(filters, count).map(filter => [filter.slot, filter]));
    const blocked = [...inside.values()].filter(filter => filter.blocked).length;
    return { filtered: inside.size - blocked, blocked, free: count - inside.size };
}

/** The one count the row and the grid both show: "30 filtered · 10 blocked · 0 free" */
export function slotCountsText({ filtered, blocked, free }: SlotCounts): string {
    return `${filtered} filtered · ${blocked} blocked · ${free} free`;
}
