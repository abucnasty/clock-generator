import type { ChestConfig } from "../config";
import { decodedItemRef, slotFilterRowStanding, type ContainerSupplyReason } from "../config/chest-filters";
import {
    chestAcceptsAny,
    infinitySupply,
    machinePossibleItems,
    PLAIN_SUPPLY,
    supplyOfChest,
    unsourcedContainers,
    withSpoilResults,
    type SupplyContainer,
    type SupplyMove,
} from "../config/container-supply";
import type { FactorioData } from "../data/factorio-data-types";
import { ItemSet, type ItemQuality, type ItemRef } from "../data/item-ref";
import { byNumber, own } from "./assemble-data";
import { ofKind, type BuildEntity } from "./build-entity";
import { filterLetsThrough, recipeItems, requestsOf, resolveInserterFilters, type BuildFlows, type FlowsData } from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { UnsourcedChest } from "./outcome";
import { withSlotsBehindRedBarBlocked } from "./wagon-red-bar";
import type { BuildWorld } from "./world";

interface UnsourcedChestsInput {
    world: BuildWorld;
    geometry: BuildGeometry;
    entity_of: ReadonlyMap<number, BuildEntity>;
    flows: BuildFlows & { requester_blockers: readonly { entity_number: number }[] };
    flows_data: FlowsData;
    inserter_filters: ReturnType<typeof resolveInserterFilters>;
    chest_overrides?: Readonly<Record<number, { remove_cargo?: boolean }>>;
    throttle_chests: ReadonlySet<number>;
    throttle_inserters: ReadonlySet<number>;
    omitted_supplies: ReadonlySet<number>;
    omitted_supply_chests: ReadonlySet<number>;
    stated_empty_lines: ReadonlySet<number>;
    line_of_piece: ReadonlyMap<number, number>;
    left_out_inserters: readonly { entity_number: number; end: "pickup" | "drop" }[];
    held_inserters: ReadonlySet<number>;
    pickup_at_no_slots: ReadonlySet<number>;
    data: FactorioData;
}

const BLOCKED_SUPPLY: SupplyContainer = { supply: { kind: "sourced", mayEnter: () => false }, accepts_any: false };

/** Input loaders that drop into a container, which are not modelled as a supply. */
function loaderFedChests(world: BuildWorld): Set<number> {
    return new Set(
        world.pieces.flatMap(piece =>
            piece.kind === "loader" && piece.end === "input" && piece.loader?.chest != null
                ? [piece.loader.chest]
                : [],
        ),
    );
}

function containerSlotsOf(data: FactorioData): (type: ChestConfig["type"], quality: string) => number {
    return (type, quality) => {
        const row = own(data.container, type);
        if (row === undefined) return Infinity;
        const factor = own(data.quality_inventory, quality)?.cargo_wagon_inventory_size_multiplier ?? 1;
        return Math.floor(row.inventory_size * (row.quality_affects_inventory_size ? factor : 1));
    };
}

/** Open slot count of a placed chest from its prototype, quality, and red bar. */
function chestOpenSlots(entity: BuildEntity, data: FactorioData): number {
    const row = own(data.chest, entity.prototype) as { inventory_size?: number; quality_affects_inventory_size?: boolean } | undefined;
    const base = row?.inventory_size ?? 0;
    const factor = own(data.quality_inventory, entity.quality)?.cargo_wagon_inventory_size_multiplier ?? 1;
    const total = Math.floor(base * (row?.quality_affects_inventory_size ? factor : 1));
    const bar = ofKind(entity, "chest")?.bar;
    return bar === undefined ? total : Math.min(total, Math.max(0, bar));
}

function placedVehicleChest(entity: BuildEntity, type: "car" | "tank" | "cargo-wagon", data: FactorioData): ChestConfig {
    const raw = (ofKind(entity, "vehicle")?.inventory?.filters ?? []).flatMap(row => {
        const standing = slotFilterRowStanding(row);
        if (standing.kind === "ignored") return [];
        return [standing.kind === "blocks" ? { slot: row.index, blocked: true as const } : { slot: row.index, item: standing.item }];
    });
    const slot_filters = type === "cargo-wagon" ? withSlotsBehindRedBarBlocked(raw, entity, data) : raw;
    return {
        type,
        id: entity.entity_number,
        ...(type === "cargo-wagon" && { quality: entity.quality }),
        ...(slot_filters.length > 0 && { slot_filters }),
    } as ChestConfig;
}

/** Supply kind and entry rule of one placed container, read directly from the entity. */
function placedContainerSupply(
    prototype: string,
    entity: BuildEntity,
    remove_silo_cargo: boolean,
    item_names: ReadonlySet<string>,
    data: FactorioData,
    containerSlots: (type: ChestConfig["type"], quality: string) => number,
): SupplyContainer {
    if (prototype === "infinity-container") {
        const infinity = ofKind(entity, "chest")?.infinity;
        const rows = (infinity?.filters ?? []).flatMap(row => {
            const item = decodedItemRef(row.item, row.quality);
            return item === undefined ? [] : [{ item, count: row.count, mode: row.mode }];
        });
        const supply = infinitySupply(rows, infinity?.remove_unfiltered_items === true);
        if (supply.kind === "sourced" && chestOpenSlots(entity, data) <= 0) return BLOCKED_SUPPLY;
        return { supply, accepts_any: supply.kind === "sourced" };
    }
    if (prototype === "rocket-silo") {
        return remove_silo_cargo ? { supply: { kind: "nothing" }, accepts_any: false } : { supply: PLAIN_SUPPLY, accepts_any: true };
    }
    if (prototype === "car" || prototype === "cargo-wagon") {
        const vehicle_type = prototype === "cargo-wagon" ? "cargo-wagon" : entity.prototype === "tank" ? "tank" : "car";
        const chest = placedVehicleChest(entity, vehicle_type, data);
        const supply = supplyOfChest(chest, containerSlots);
        return { supply, accepts_any: chestAcceptsAny(chest, supply) };
    }
    if (prototype === "logistic-container" && entity.prototype === "requester-chest") {
        const chest_entity = ofKind(entity, "chest");
        const requested = chest_entity !== undefined ? requestsOf(chest_entity, item_names) : undefined;
        if (requested instanceof ItemSet && requested.size > 0) {
            return { supply: { kind: "itself", gives: requested }, accepts_any: false };
        }
    }
    return chestOpenSlots(entity, data) > 0 ? { supply: PLAIN_SUPPLY, accepts_any: true } : BLOCKED_SUPPLY;
}

/**
 * Emptied containers in the current view that have no supply, using the shared container supply rule.
 */
export function unsourcedChestsOf(input: UnsourcedChestsInput): { unsourced_chests?: UnsourcedChest[] } {
    const {
        world, geometry, entity_of, flows, flows_data, inserter_filters,
        chest_overrides, throttle_chests, throttle_inserters, omitted_supplies, omitted_supply_chests,
        stated_empty_lines, line_of_piece, left_out_inserters, held_inserters, pickup_at_no_slots, data,
    } = input;

    const containerSlots = containerSlotsOf(data);
    const spoilOf = (name: string): string | undefined => own(data.item_prototype, name)?.spoil_result;
    const blocked_requesters = new Set(flows.requester_blockers.map(blocker => blocker.entity_number));
    const item_names = new Set(Object.keys(data.item));
    const at_most_only = new Set<number>();
    const containers = new Map<number, SupplyContainer>();
    for (const placed of world.entities) {
        if (placed.kind !== "chest" || placed.prototype === null || placed.prototype === "linked-container") continue;
        const n = placed.entity_number;
        if (throttle_chests.has(n) || omitted_supply_chests.has(n)) continue;
        if (blocked_requesters.has(n)) continue;
        const entity = entity_of.get(n);
        if (entity === undefined) continue;
        if (entity.kind === "chest" && entity.circuit_set?.requests !== undefined) continue;

        if (placed.prototype === "infinity-container") {
            const infinity = ofKind(entity, "chest")?.infinity;
            const rows = (infinity?.filters ?? []).filter(row => decodedItemRef(row.item, row.quality) !== undefined);
            if (rows.length > 0 && rows.every(row => row.mode === "at-most")) at_most_only.add(n);
        }
        containers.set(n, placedContainerSupply(
            placed.prototype,
            entity,
            chest_overrides?.[n]?.remove_cargo === true,
            item_names,
            data,
            containerSlots,
        ));
    }

    const open_belt_lines = new Set(
        flows.questions.filter(q => q.type === "lane-item").map(q => q.subject.entity_number),
    );
    const items_of_line = new Map<number, ItemSet>();
    for (const lane of flows.lanes) {
        let set = items_of_line.get(lane.line);
        if (set === undefined) items_of_line.set(lane.line, (set = new ItemSet()));
        for (const item of lane.items) set.add(item);
    }
    const furnace_recipes = new Map(flows.machines.map(machine => [machine.entity_number, machine]));
    const machineProducts = (n: number): ItemRef[] | undefined => {
        const entity = entity_of.get(n);
        if (entity === undefined) return undefined;
        const machine_flow = furnace_recipes.get(n);
        const recipe = machine_flow?.recipe ?? ofKind(entity, "machine")?.recipe;
        if (!recipe) return undefined;
        const quality = (machine_flow?.quality ?? ofKind(entity, "machine")?.recipe_quality ?? "normal") as ItemQuality;
        const results = recipeItems(flows_data, recipe, "results", quality);
        const ingredients = recipeItems(flows_data, recipe, "ingredients", quality);
        const meta = own(data.crafting_machine, entity.prototype);
        return machinePossibleItems(results, ingredients, meta, spoilOf);
    };

    const left_out_pickup = new Set(
        left_out_inserters
            .filter(entry => entry.end === "pickup" && !held_inserters.has(entry.entity_number) && !pickup_at_no_slots.has(entry.entity_number))
            .map(entry => entry.entity_number),
    );
    const chest_flow_items = new Map(flows.chests.map(chest => [chest.entity_number, chest.items]));
    const isLeftOutFiller = (end: BuildGeometry["ends"][number]): boolean => {
        if (end.sink?.target !== "chest" || !left_out_pickup.has(end.inserter) || omitted_supplies.has(end.inserter) || throttle_inserters.has(end.inserter)) return false;
        if (end.source === null) return true;
        if (end.source.target === "belt") return !stated_empty_lines.has(line_of_piece.get(end.source.entity_number) ?? -1);
        if (end.source.target === "chest") {
            const entry = containers.get(end.source.entity_number);
            return entry === undefined || (entry.accepts_any !== false && (chest_flow_items.get(end.source.entity_number)?.length ?? 0) >= 2);
        }
        return true;
    };

    const held = new Map<number, ItemSet | null>();
    const broughtItems = (end: BuildGeometry["ends"][number], lets?: (item: ItemRef) => boolean, include_chest = false): readonly ItemRef[] | undefined => {
        if (end.source === null) return undefined;
        let possible: readonly ItemRef[] | undefined;
        if (end.source.target === "belt") {
            const line = line_of_piece.get(end.source.entity_number);
            if (line === undefined) return undefined;
            if (stated_empty_lines.has(line)) return [];
            if (open_belt_lines.has(line)) return undefined;
            const line_items = items_of_line.get(line);
            if (line_items !== undefined && line_items.size > 0) possible = withSpoilResults([...line_items], spoilOf);
        } else if (end.source.target === "machine") {
            possible = machineProducts(end.source.entity_number);
        } else if (include_chest) {
            const source_held = held.get(end.source.entity_number);
            if (source_held !== undefined && source_held !== null) possible = [...source_held];
        }
        return possible === undefined ? undefined : lets ? possible.filter(lets) : possible;
    };

    const left_out_fillers = new Map<number, BuildGeometry["ends"][number][]>();
    const moves: SupplyMove[] = [
        ...geometry.ends.flatMap((end): SupplyMove[] => {
            if (isLeftOutFiller(end)) {
                left_out_fillers.set(end.sink!.entity_number, [...(left_out_fillers.get(end.sink!.entity_number) ?? []), end]);
                return [];
            }
            if (end.source === null || end.sink === null) return [];
            if (omitted_supplies.has(end.inserter) || throttle_inserters.has(end.inserter)) return [];

            const from = end.source.target === "chest" ? end.source.entity_number : null;
            const to = end.sink.target === "chest" ? end.sink.entity_number : null;
            const filter = inserter_filters.get(end.inserter);
            const lets = filter !== undefined ? (item: ItemRef) => filterLetsThrough(filter, item) : undefined;
            const items = broughtItems(end, lets);
            return [{ from, to, ...(items !== undefined && { items }), ...(lets !== undefined && { lets }) }];
        }),
        ...flows.drills.flatMap((drill): SupplyMove[] =>
            drill.target?.kind === "chest"
                ? [{ from: null, to: drill.target.entity_number, ...(drill.ore && { items: [drill.ore.item] }) }]
                : [],
        ),
        ...flows.recyclers.flatMap((recycler): SupplyMove[] => {
            if (recycler.target?.kind !== "chest") return [];
            const items = machineProducts(recycler.entity_number);
            return [{ from: null, to: recycler.target.entity_number, ...(items !== undefined && { items }) }];
        }),
    ];

    const leftOutReasonOf = (id: number): { reason: ContainerSupplyReason; source_entity?: number } | undefined => {
        const entry = containers.get(id);
        const fillers = left_out_fillers.get(id);
        if (entry?.supply.kind !== "sourced" || fillers === undefined) return undefined;
        let unknown_source = false;
        let slots_rejected = false;
        for (const end of [...fillers].sort((a, b) => byNumber(a.inserter, b.inserter))) {
            const filter = inserter_filters.get(end.inserter);
            const items = broughtItems(end, filter ? item => filterLetsThrough(filter, item) : undefined, true);
            if (items !== undefined && items.length === 0) continue;
            const check = items ?? (filter !== undefined && !filter.blacklist && filter.items.length > 0 ? filter.items : undefined);
            if (check !== undefined && !check.some(entry.supply.mayEnter)) {
                slots_rejected = true;
                continue;
            }
            if (end.source !== null) return { reason: "unsimulated-source", source_entity: end.source.entity_number };
            unknown_source = true;
        }
        return unknown_source ? { reason: "unknown-source" } : slots_rejected ? { reason: "slots-reject" } : undefined;
    };

    const loader_fed = loaderFedChests(world);
    const recycler_target_chests = new Set(
        flows.recyclers.flatMap(recycler => recycler.target?.kind === "chest" ? [recycler.target.entity_number] : []),
    );
    const found = unsourcedContainers(containers, moves, spoilOf, held)
        .filter(({ id, kind }) => {
            const proto = world.entity(id)?.prototype;
            if (kind === "nothing" && proto === "rocket-silo") return false;
            return !(kind === "nothing" && proto === "infinity-container" && recycler_target_chests.has(id));
        })
        .map(({ id, kind, reason }): UnsourcedChest => {
            const proto = world.entity(id)?.prototype;
            if (kind === "nothing" && at_most_only.has(id)) return { entity_number: id, kind, reason: "at-most" };
            if (reason !== undefined) return { entity_number: id, kind, reason };
            const left_out = kind === "sourced" ? leftOutReasonOf(id) : undefined;
            if (left_out !== undefined && left_out.reason !== "slots-reject") {
                return { entity_number: id, kind, ...left_out };
            }
            const final_reason: ContainerSupplyReason | undefined = kind === "sourced" && loader_fed.has(id)
                ? "loader"
                : left_out?.reason
                    ?? (kind === "sourced" && proto === "infinity-container" ? "empty-infinity" : undefined);
            return {
                entity_number: id,
                kind,
                ...(final_reason !== undefined && { reason: final_reason }),
            };
        })
        .sort((a, b) => byNumber(a.entity_number, b.entity_number));
    return found.length > 0 ? { unsourced_chests: found } : {};
}
