import type { ChestConfig } from "../config";
import { decodedItemRef, slotFilterRowStanding } from "../config/chest-filters";
import {
    chestAcceptsAny,
    infinitySupply,
    PLAIN_SUPPLY,
    supplyOfChest,
    unsourcedContainers,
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
    listed_chests: readonly ChestConfig[];
    kept_chests: readonly { id: number; entity_number: number }[];
    no_slot_chests: ReadonlySet<number>;
    throttle_chests: ReadonlySet<number>;
    throttle_inserters: ReadonlySet<number>;
    omitted_supplies: ReadonlySet<number>;
    omitted_supply_chests: ReadonlySet<number>;
    auto_remove_cargo: ReadonlyMap<number, boolean>;
    line_of_piece: ReadonlyMap<number, number>;
    data: FactorioData;
}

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

function unconfiguredVehicleChest(entity: BuildEntity, type: "car" | "tank" | "cargo-wagon", data: FactorioData): ChestConfig {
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

/**
 * Emptied containers in the current view that have no supply, using the shared container supply rule.
 */
export function unsourcedChestsOf(input: UnsourcedChestsInput): { unsourced_chests?: UnsourcedChest[] } {
    const {
        world, geometry, entity_of, flows, flows_data, inserter_filters,
        listed_chests, kept_chests, no_slot_chests, throttle_chests,
        throttle_inserters, omitted_supplies, omitted_supply_chests, auto_remove_cargo, line_of_piece, data,
    } = input;

    const containerSlots = containerSlotsOf(data);
    const chest_by_id = new Map(listed_chests.map(chest => [chest.id, chest]));
    const chest_by_entity = new Map<number, ChestConfig>();
    for (const kept of kept_chests) {
        const chest = chest_by_id.get(kept.id);
        if (chest !== undefined) chest_by_entity.set(kept.entity_number, chest);
    }

    const blocked_requesters = new Set(flows.requester_blockers.map(blocker => blocker.entity_number));
    const item_names = new Set(Object.keys(data.item));
    const containers = new Map<number, SupplyContainer>();
    for (const placed of world.entities) {
        if (placed.kind !== "chest" || placed.prototype === "linked-container") continue;
        const n = placed.entity_number;
        if (throttle_chests.has(n) || omitted_supply_chests.has(n)) continue;
        if (blocked_requesters.has(n)) continue;
        if (no_slot_chests.has(n)) {
            containers.set(n, { supply: { kind: "sourced", mayEnter: () => false }, accepts_any: false });
            continue;
        }
        const entity = entity_of.get(n);
        if (entity === undefined) continue;
        if (entity.kind === "chest" && entity.circuit_set?.requests !== undefined) continue;

        const listed = chest_by_entity.get(n);
        if (listed !== undefined) {
            // Automatic end-of-line cargo removal applies only when no kept inserter empties the silo,
            // so left-out inserters (such as at an unclocked furnace) must not read it as a removing source.
            const effective = listed.type === "rocket-silo" && auto_remove_cargo.get(n) === true
                ? { ...listed, remove_cargo: false }
                : listed;
            const supply = supplyOfChest(effective, containerSlots);
            containers.set(n, { supply, accepts_any: chestAcceptsAny(effective, supply) });
            continue;
        }
        if (placed.prototype === "logistic-container" && entity.prototype === "requester-chest") {
            const chest_entity = ofKind(entity, "chest");
            const requested = chest_entity !== undefined ? requestsOf(chest_entity, item_names) : undefined;
            if (requested instanceof ItemSet && requested.size > 0) {
                containers.set(n, { supply: { kind: "itself", gives: requested }, accepts_any: false });
                continue;
            }
        }
        if (placed.prototype === "infinity-container") {
            const infinity = ofKind(entity, "chest")?.infinity;
            const rows = (infinity?.filters ?? []).flatMap(row => {
                const item = decodedItemRef(row.item, row.quality);
                return item === undefined ? [] : [{ item, count: row.count, mode: row.mode }];
            });
            containers.set(n, { supply: infinitySupply(rows, infinity?.remove_unfiltered_items === true), accepts_any: true });
            continue;
        }
        if (placed.prototype === "car" || placed.prototype === "tank" || placed.prototype === "cargo-wagon") {
            const chest = unconfiguredVehicleChest(entity, placed.prototype, data);
            const supply = supplyOfChest(chest, containerSlots);
            containers.set(n, { supply, accepts_any: chestAcceptsAny(chest, supply) });
            continue;
        }
        containers.set(n, { supply: PLAIN_SUPPLY, accepts_any: true });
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
        const machine_flow = furnace_recipes.get(n);
        const recipe = machine_flow?.recipe ?? ofKind(entity, "machine")?.recipe;
        if (!recipe) return undefined;
        const quality = (machine_flow?.quality ?? ofKind(entity, "machine")?.recipe_quality ?? "normal") as ItemQuality;
        const results = recipeItems(flows_data, recipe, "results", quality);
        return results.length > 0 ? results : undefined;
    };

    const moves: SupplyMove[] = [
        ...geometry.ends.flatMap((end): SupplyMove[] => {
            if (end.source === null || end.sink === null) return [];
            if (omitted_supplies.has(end.inserter) || throttle_inserters.has(end.inserter)) return [];

            const from = end.source.target === "chest" ? end.source.entity_number : null;
            const to = end.sink.target === "chest" ? end.sink.entity_number : null;
            const filter = inserter_filters.get(end.inserter);
            const lets = filter !== undefined ? (item: ItemRef) => filterLetsThrough(filter, item) : undefined;
            let items: readonly ItemRef[] | undefined;

            if (end.source.target === "belt") {
                const line = line_of_piece.get(end.source.entity_number);
                if (line !== undefined && !open_belt_lines.has(line)) {
                    const line_items = items_of_line.get(line);
                    if (line_items !== undefined && line_items.size > 0) {
                        items = lets ? [...line_items].filter(lets) : [...line_items];
                    }
                }
            } else if (end.source.target === "machine") {
                const results = machineProducts(end.source.entity_number);
                if (results !== undefined) items = lets ? results.filter(lets) : results;
            } else if (from !== null) {
                const src = containers.get(from);
                if (src?.supply.kind === "itself") {
                    items = lets ? [...src.supply.gives].filter(lets) : [...src.supply.gives];
                }
            }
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

    const loader_fed = loaderFedChests(world);
    const recycler_target_chests = new Set(
        flows.recyclers.flatMap(recycler => recycler.target?.kind === "chest" ? [recycler.target.entity_number] : []),
    );
    const found = unsourcedContainers(containers, moves)
        .filter(({ id, kind }) => !(kind === "nothing" && world.entity(id)?.prototype === "infinity-container" && recycler_target_chests.has(id)))
        .map(({ id, kind }): UnsourcedChest => ({
            entity_number: id,
            kind,
            ...(kind === "sourced" && loader_fed.has(id) && { loader_fed: true as const }),
        }))
        .sort((a, b) => byNumber(a.entity_number, b.entity_number));
    return found.length > 0 ? { unsourced_chests: found } : {};
}
