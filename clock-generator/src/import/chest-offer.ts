import type { ChestConfig } from '../config';
import { decodedItemRef, slotFilterRowStanding } from '../config/chest-filters';
import { infinitySupply, PLAIN_SUPPLY, supplyOfChest, type ContainerSupply } from '../config/container-supply';
import type { FactorioData } from '../data/factorio-data-types';
import { ItemSet, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import { ofKind, type BuildEntity } from './build-entity';
import { own, recipeItems, requestsOf, type FlowsData } from './flows-helpers';
import { withSlotsBehindRedBarBlocked } from './wagon-red-bar';

/** Minimal game-data slice needed to compute a placed container's supply kind and slot acceptance. */
export type ContainerSlotsData = Pick<Partial<FactorioData>, "chest" | "container" | "quality_inventory">;

const BLOCKED_SUPPLY: ContainerSupply = { kind: "sourced", mayEnter: () => false };

function scaledSlots(
    row: { inventory_size?: number; quality_affects_inventory_size?: boolean } | undefined,
    quality: string,
    data: ContainerSlotsData,
    fallback: number,
): number {
    if (row?.inventory_size === undefined) return fallback;
    const factor = data.quality_inventory ? own(data.quality_inventory, quality)?.cargo_wagon_inventory_size_multiplier ?? 1 : 1;
    return Math.floor(row.inventory_size * (row.quality_affects_inventory_size ? factor : 1));
}

function chestOpenSlots(entity: BuildEntity, data: ContainerSlotsData): number {
    const total = data.chest ? scaledSlots(own(data.chest, entity.prototype), entity.quality, data, 0) : Infinity;
    const bar = ofKind(entity, "chest")?.bar;
    return bar === undefined ? total : Math.min(total, Math.max(0, bar));
}

/** The supply of a placed infinity chest read from its blueprint rows. */
export function infinityChestSupply(chest: Extract<BuildEntity, { kind: "chest" }> | undefined): ContainerSupply {
    const rows = (chest?.infinity?.filters ?? []).flatMap(({ item: name, quality, count, mode }) => {
        const item = decodedItemRef(name, quality);
        return item === undefined ? [] : [{ item, count, mode }];
    });
    return infinitySupply(rows, chest?.infinity?.remove_unfiltered_items === true);
}

function placedVehicleChest(entity: BuildEntity, type: "car" | "tank" | "cargo-wagon", data: ContainerSlotsData): ChestConfig {
    const raw = (ofKind(entity, "vehicle")?.inventory?.filters ?? []).flatMap(row => {
        const standing = slotFilterRowStanding(row);
        if (standing.kind === "ignored") return [];
        return [standing.kind === "blocks" ? { slot: row.index, blocked: true as const } : { slot: row.index, item: standing.item }];
    });
    const slot_filters = type === "cargo-wagon" && data.container && data.quality_inventory && own(data.container, "cargo-wagon")
        ? withSlotsBehindRedBarBlocked(raw, entity, { container: data.container, quality_inventory: data.quality_inventory })
        : raw;
    return {
        type,
        id: entity.entity_number,
        ...(type === "cargo-wagon" && { quality: entity.quality }),
        ...(slot_filters.length > 0 && { slot_filters }),
    } as ChestConfig;
}

/** Shared container supply rule for a placed entity in the blueprint import. */
export function placedContainerSupply(
    entity: BuildEntity,
    prototype: string,
    removes_cargo: boolean,
    item_names: ReadonlySet<string>,
    data: ContainerSlotsData,
): ContainerSupply {
    if (prototype === "car" || prototype === "cargo-wagon") {
        const type = prototype === "cargo-wagon" ? "cargo-wagon" : entity.prototype === "tank" ? "tank" : "car";
        if (type === "cargo-wagon" && (ofKind(entity, "vehicle")?.inventory?.bar ?? Infinity) <= 0) return BLOCKED_SUPPLY;
        return supplyOfChest(
            placedVehicleChest(entity, type, data),
            (kind, quality) => data.container ? scaledSlots(own(data.container, kind), quality, data, Infinity) : Infinity,
        );
    }
    if (prototype === "rocket-silo") return removes_cargo ? { kind: "nothing" } : { ...PLAIN_SUPPLY, when_empty: "empty-silo" };
    const chest = ofKind(entity, "chest");
    if (prototype === "infinity-container") {
        const supply = infinityChestSupply(chest);
        if (supply.kind !== "sourced") return supply;
        return chestOpenSlots(entity, data) > 0 ? supply : BLOCKED_SUPPLY;
    }
    if (chest && entity.prototype === "requester-chest") {
        const requested = requestsOf(chest, item_names);
        if (requested instanceof ItemSet && requested.size > 0) return { kind: "itself", gives: requested };
    }
    return chestOpenSlots(entity, data) > 0 ? PLAIN_SUPPLY : BLOCKED_SUPPLY;
}

/**
 * The items a rocket silo uses for rocket parts: they go into its input slots and never come out. The caller says which
 * recipe the silo has: the flows read the blueprint's first, the silo checks always take the prototype's fixed one.
 */
export const siloIngredients = (data: FlowsData, recipe: string | undefined, quality: ItemQuality = "normal"): ItemRef[] =>
    recipe === undefined ? [] : recipeItems(data, recipe, "ingredients", quality);

/** The items of a vehicle's or rocket silo's initial `contents` that can come out of it: positive count, and for a rocket silo excluding its fixed recipe's ingredients. */
export function extractableChestContents(
    contents: readonly { item: ItemRef; count: number }[],
    silo_ingredients: readonly ItemRef[] = [],
): ItemRef[] {
    return contents
        .filter(entry => entry.count > 0 && !silo_ingredients.some(ingredient => sameItem(ingredient, entry.item)))
        .map(entry => entry.item);
}

/** What a plain container, vehicle, or rocket silo offers to an inserter taking from it. */
export type ChestOffer = {
    /** Items the chest can give to a taker; `null` when nothing is known yet. */
    items: ItemSet | null;
    /** Items guaranteed by blueprint slot filters (absent once stated contents replace those filters). */
    proven: ItemSet;
    /** True when stated contents supply the full starting state. */
    has_stated_contents: boolean;
};

/**
 * What a plain container, vehicle, or rocket silo offers:
 * when `stated_contents` is provided, it replaces `slot_filters` as a source (yielding stated items plus incoming feeds)
 * without making stated items proven blueprint feeds. Otherwise non-empty `slot_filters` apply, falling back to `incoming`.
 * Stated containers with an unknown incoming feed are re-solved without `stated_contents` in `flows-solve.ts`.
 */
export function chestOffer(
    slot_filters: ItemSet,
    incoming: ItemSet | undefined,
    stated_contents?: ItemSet,
): ChestOffer {
    if (stated_contents !== undefined) {
        return {
            items: new ItemSet([...stated_contents, ...(incoming ?? [])]),
            proven: new ItemSet(),
            has_stated_contents: true,
        };
    }
    return {
        items: slot_filters.size > 0 ? slot_filters : incoming ?? null,
        proven: slot_filters,
        has_stated_contents: false,
    };
}
