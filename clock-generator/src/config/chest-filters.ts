/**
 * One rule for decoding stored items and deciding what counts in a logistic request row or a vehicle slot filter row.
 * Shared by the blueprint import (`flows-helpers.ts`, `assemble-build.ts`) and the layout editor via `clock-generator/light`.
 */
import { isItemQuality, itemRef, type ItemRef } from "../data/item-ref";
import { BLOCKED_SLOT_MARKERS } from "./slot-markers";

/**
 * Converts a stored item name and quality from a blueprint or saved record into a validated `ItemRef`,
 * or `undefined` when the name is empty/contains `/` or the quality is not a known game quality.
 */
export function decodedItemRef(item: string | null | undefined, quality: string = "normal"): ItemRef | undefined {
    return typeof item !== "string" || item === "" || item.includes("/") || !isItemQuality(quality)
        ? undefined
        : itemRef(item, quality);
}

export interface RequestSectionMeta {
    active?: boolean;
    multiplier?: number;
}

export interface RequestRowInput {
    item?: string | null;
    type?: string;
    quality?: string;
    comparator?: string;
    count?: number;
}

export type RequestRowStanding =
    | { kind: "counts"; item: ItemRef }
    | { kind: "blocks"; reason: "inexact" }
    | { kind: "blocks"; reason: "quality"; item: string; quality: string }
    | { kind: "ignored" };

/** Whether a logistic request section is active and counts for supply. */
export const isActiveRequestSection = (section: RequestSectionMeta): boolean =>
    section.active !== false && (section.multiplier ?? 1) > 0;

/**
 * Classifies one request row inside a logistic chest section: counts (normal-quality exact item),
 * blocks (`inexact` comparator/type/unknown item/unknown quality, or non-normal `quality`), or ignored
 * (inactive section, non-positive multiplier, or non-positive count).
 */
export function requestRowStanding(
    row: RequestRowInput,
    section: RequestSectionMeta,
    item_names?: ReadonlySet<string>,
): RequestRowStanding {
    if (!isActiveRequestSection(section) || (row.count ?? 0) <= 0) return { kind: "ignored" };
    const quality = row.quality ?? "normal";
    if (!row.item || (item_names !== undefined && !item_names.has(row.item))
        || (row.type ?? "item") !== "item" || (row.comparator ?? "=") !== "="
        || quality === "quality-unknown") {
        return { kind: "blocks", reason: "inexact" };
    }
    if (quality !== "normal") return { kind: "blocks", reason: "quality", item: row.item, quality };
    const decoded = decodedItemRef(row.item, quality);
    return decoded === undefined ? { kind: "blocks", reason: "inexact" } : { kind: "counts", item: decoded };
}

export interface SlotFilterRowInput {
    item?: string | null;
    quality?: string;
    comparator?: string;
}

export type SlotFilterRowStanding =
    | { kind: "counts"; item: ItemRef }
    | { kind: "blocks" }
    | { kind: "ignored" };

/**
 * Classifies one vehicle inventory slot filter row: counts (exact item with known quality),
 * blocks the slot (blocked slot marker), or ignored (non-`=` comparator, unknown quality, or invalid item).
 */
export function slotFilterRowStanding(row: SlotFilterRowInput): SlotFilterRowStanding {
    if (!row.item) return { kind: "ignored" };
    if ((BLOCKED_SLOT_MARKERS as readonly string[]).includes(row.item)) return { kind: "blocks" };
    if ((row.comparator ?? "=") !== "=") return { kind: "ignored" };
    const decoded = decodedItemRef(row.item, row.quality ?? "normal");
    return decoded === undefined ? { kind: "ignored" } : { kind: "counts", item: decoded };
}

export type InserterFilterRowReason = "no-item" | "quality" | "comparator";

export type InserterFilterRowStanding =
    | { kind: "counts"; item: ItemRef }
    | { kind: "blocks"; reason: "quality" | "comparator" }
    | { kind: "ignored"; reason: "no-item" };

/**
 * Classifies one inserter filter row: counts (exact item with known quality and `=` comparator),
 * blocks the clock (`quality` or `comparator`), or ignored (`no-item`).
 */
export function inserterFilterRowStanding(row: SlotFilterRowInput): InserterFilterRowStanding {
    if (!row.item) return { kind: "ignored", reason: "no-item" };
    const decoded = decodedItemRef(row.item, row.quality);
    if (decoded === undefined) return { kind: "blocks", reason: "quality" };
    if ((row.comparator ?? "=") !== "=") return { kind: "blocks", reason: "comparator" };
    return { kind: "counts", item: decoded };
}

export type ContainerSupplyReason =
    | "loader"
    | "closed-slots"
    | "slots-reject"
    | "item-reject"
    | "at-most"
    | "empty-infinity"
    | "empty-silo"
    | "unsimulated-source"
    | "unsimulated-belt-item"
    | "unsimulated-drill-item"
    | "unknown-source";

/** User-facing refusal text for one unsourced, loader-only-fed, slot-blocked, or non-supplying container. */
export function containerSupplyMessage(
    name: string,
    kind: "sourced" | "nothing",
    reason?: ContainerSupplyReason,
    source_name?: string,
): string {
    if (reason === "at-most") {
        return `${name} is emptied, but its "at most" filter supplies nothing. Clear that filter and add the item again with a count above 0, or remove the inserter that empties it.`;
    }
    if (kind === "nothing") {
        return `${name} is emptied, but its settings supply nothing. Set a count above 0 for the item it shall supply, or remove the inserter that empties it.`;
    }
    if (reason === "closed-slots") {
        return `${name} is emptied, but all of its slots are closed so nothing can enter it. Open at least one slot, or remove the inserter that empties it.`;
    }
    if (reason === "item-reject") {
        return `${name} is emptied, and its item setting accepts nothing that is brought. Change its item or what fills it, or remove the inserter that empties it.`;
    }
    if (reason === "slots-reject") {
        return `${name} is emptied, and its open slots accept nothing that is brought. Open a slot or change its slot filters, or remove the inserter that empties it.`;
    }
    if (reason === "unsimulated-belt-item") {
        return `${name} is emptied, and an inserter takes an item from ${source_name ?? "a belt"} that the clock generator does not simulate there. Use an infinity chest that supplies its item.`;
    }
    if (reason === "unsimulated-drill-item") {
        return `${name} is emptied, and ${source_name ?? "a drill"} produces an item that the clock generator does not simulate there. Use an infinity chest that supplies its item.`;
    }
    if (reason === "unsimulated-source") {
        return `${name} is emptied, and ${source_name ?? "its source"} is not simulated. Use an infinity chest that supplies its item.`;
    }
    if (reason === "unknown-source") {
        return `${name} is emptied, and the inserter that should fill it takes from a place where the clock generator knows no source. Use an infinity chest that supplies its item.`;
    }
    if (reason === "loader") {
        return `${name} is emptied, and only a loader fills it. Loaders are not modelled as a supply. Replace the loader with an inserter, or use an infinity chest that supplies its item.`;
    }
    if (reason === "empty-infinity") {
        return `${name} is emptied, and nothing in the build puts items into it. Set an item with a count above 0, or feed it from a belt pickup.`;
    }
    if (reason === "empty-silo") {
        return `${name} is emptied, and nothing in the build puts items into it. Add an inserter or a drill that fills it, or use an infinity chest that supplies its item.`;
    }
    return `${name} is emptied, and nothing in the build puts items into it. Add an inserter, a drill or a recycler that fills it, or use an infinity chest that supplies its item.`;
}
