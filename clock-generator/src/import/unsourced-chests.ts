import type { ChestConfig } from "../config";
import { decodedItemRef, slotFilterRowStanding, type ContainerSupplyReason } from "../config/chest-filters";
import {
    infinitySupply,
    machinePossibleItems,
    PLAIN_SUPPLY,
    supplyOfChest,
    unsourcedContainers,
    type ContainerSupply,
    type SupplyMove,
} from "../config/container-supply";
import type { FactorioData } from "../data/factorio-data-types";
import { ITEM_QUALITIES, ItemSet, itemRef, type ItemQuality, type ItemRef } from "../data/item-ref";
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
    not_clocked?: readonly { entity_number: number; code: string }[];
    quality_module_owners?: readonly number[];
    data: FactorioData;
}

const BLOCKED_SUPPLY: ContainerSupply = { kind: "sourced", mayEnter: () => false };

function scaledSlots(
    row: { inventory_size?: number; quality_affects_inventory_size?: boolean } | undefined,
    quality: string,
    data: FactorioData,
    fallback: number,
): number {
    if (row?.inventory_size === undefined) return fallback;
    const factor = own(data.quality_inventory, quality)?.cargo_wagon_inventory_size_multiplier ?? 1;
    return Math.floor(row.inventory_size * (row.quality_affects_inventory_size ? factor : 1));
}

function chestOpenSlots(entity: BuildEntity, data: FactorioData): number {
    const total = scaledSlots(own(data.chest, entity.prototype), entity.quality, data, 0);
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

function placedContainerSupply(
    prototype: string,
    entity: BuildEntity,
    remove_silo_cargo: boolean,
    item_names: ReadonlySet<string>,
    data: FactorioData,
    containerSlots: (type: ChestConfig["type"], quality: string) => number,
    named: ItemRef[],
): ContainerSupply {
    if (prototype === "infinity-container") {
        const infinity = ofKind(entity, "chest")?.infinity;
        const rows = (infinity?.filters ?? []).flatMap(row => {
            const item = decodedItemRef(row.item, row.quality);
            return item === undefined ? [] : [{ item, count: row.count, mode: row.mode }];
        });
        for (const row of rows) named.push(row.item);
        const supply = infinitySupply(rows, infinity?.remove_unfiltered_items === true);
        return supply.kind === "sourced" && chestOpenSlots(entity, data) <= 0 ? BLOCKED_SUPPLY : supply;
    }
    if (prototype === "rocket-silo") return remove_silo_cargo ? { kind: "nothing" } : PLAIN_SUPPLY;
    if (prototype === "car" || prototype === "cargo-wagon") {
        const vehicle_type = prototype === "cargo-wagon" ? "cargo-wagon" : entity.prototype === "tank" ? "tank" : "car";
        const chest = placedVehicleChest(entity, vehicle_type, data);
        if ("slot_filters" in chest && chest.slot_filters) {
            for (const slot of chest.slot_filters) if (slot.item) named.push(slot.item);
        }
        return supplyOfChest(chest, containerSlots);
    }
    if (prototype === "logistic-container" && entity.prototype === "requester-chest") {
        const chest_entity = ofKind(entity, "chest");
        const requested = chest_entity ? requestsOf(chest_entity, item_names) : undefined;
        if (requested instanceof ItemSet && requested.size > 0) return { kind: "itself", gives: requested };
    }
    return chestOpenSlots(entity, data) > 0 ? PLAIN_SUPPLY : BLOCKED_SUPPLY;
}

/** Emptied containers in the current view that have no simulated supply, using the shared finite-universe walk. */
export function unsourcedChestsOf(input: UnsourcedChestsInput): { unsourced_chests?: UnsourcedChest[] } {
    const {
        world, geometry, entity_of, flows, flows_data, inserter_filters,
        chest_overrides, throttle_chests, throttle_inserters, omitted_supplies, omitted_supply_chests,
        stated_empty_lines, line_of_piece, left_out_inserters, held_inserters, not_clocked, quality_module_owners, data,
    } = input;

    const containerSlots = (type: ChestConfig["type"], quality: string) => scaledSlots(own(data.container, type), quality, data, Infinity);
    const spoilOf = (name: string): string | undefined => own(data.item_prototype, name)?.spoil_result;
    const blocked_requesters = new Set(flows.requester_blockers.map(b => b.entity_number));
    const item_names = new Set(Object.keys(data.item));
    const at_most_only = new Set<number>();
    const containers = new Map<number, ContainerSupply>();
    const named: ItemRef[] = [...inserter_filters.values()].flatMap(f => f.items);

    for (const placed of world.entities) {
        if (placed.kind !== "chest" || placed.prototype === null || placed.prototype === "linked-container") continue;
        const n = placed.entity_number;
        if (throttle_chests.has(n) || omitted_supply_chests.has(n) || blocked_requesters.has(n)) continue;
        const entity = entity_of.get(n);
        if (!entity || (entity.kind === "chest" && entity.circuit_set?.requests !== undefined)) continue;
        if (placed.prototype === "infinity-container") {
            const rows = (ofKind(entity, "chest")?.infinity?.filters ?? []).filter(r => decodedItemRef(r.item, r.quality) !== undefined);
            if (rows.length > 0 && rows.every(r => r.mode === "at-most")) at_most_only.add(n);
        }
        containers.set(n, placedContainerSupply(placed.prototype, entity, chest_overrides?.[n]?.remove_cargo === true, item_names, data, containerSlots, named));
    }

    const open_belt_lines = new Set(flows.questions.filter(q => q.type === "lane-item").map(q => q.subject.entity_number));
    const items_of_line = new Map<number, ItemSet>();
    for (const lane of flows.lanes) {
        let set = items_of_line.get(lane.line);
        if (!set) items_of_line.set(lane.line, (set = new ItemSet()));
        for (const item of lane.items) { set.add(item); named.push(item); }
    }
    const furnace_recipes = new Map(flows.machines.map(m => [m.entity_number, m]));
    const machineProducts = (n: number): ItemRef[] | undefined => {
        const entity = entity_of.get(n);
        const flow = furnace_recipes.get(n);
        const recipe = flow?.recipe ?? ofKind(entity, "machine")?.recipe;
        if (!entity || !recipe) return undefined;
        const quality = (flow?.quality ?? ofKind(entity, "machine")?.recipe_quality ?? "normal") as ItemQuality;
        const results = recipeItems(flows_data, recipe, "results", quality);
        const ingredients = recipeItems(flows_data, recipe, "ingredients", quality);
        named.push(...results, ...ingredients);
        return machinePossibleItems(results, ingredients, own(data.crafting_machine, entity.prototype), spoilOf);
    };

    const waiting_recipe = new Set(
        (not_clocked ?? [])
            .filter(m => m.code === "machine:no-recipe" || m.code === "furnace:no-product" || m.code === "circuit:wired-recipe")
            .map(m => m.entity_number),
    );
    const quality_owners = new Set(quality_module_owners ?? []);
    const has_unknown_entity = world.entities.some(e => e.prototype === null);
    const left_out_pickup = new Set(
        left_out_inserters.filter(e => e.end === "pickup" && !held_inserters.has(e.entity_number)).map(e => e.entity_number),
    );
    const moves: SupplyMove[] = [
        ...[...geometry.ends].sort((a, b) => byNumber(a.inserter, b.inserter)).flatMap((end): SupplyMove[] => {
            if (end.sink === null || omitted_supplies.has(end.inserter) || throttle_inserters.has(end.inserter)) return [];
            const waiting_machine = end.source?.target === "machine" && waiting_recipe.has(end.source.entity_number);
            const simulated = waiting_machine || !left_out_pickup.has(end.inserter);
            const from = end.source?.target === "chest" && containers.has(end.source.entity_number) ? end.source.entity_number : null;
            const to = end.sink.target === "chest" && containers.has(end.sink.entity_number) ? end.sink.entity_number : null;
            const filter = inserter_filters.get(end.inserter);
            const lets = filter ? (item: ItemRef) => filterLetsThrough(filter, item) : undefined;
            let brings: Iterable<ItemRef> | undefined;
            let extra: SupplyMove | undefined;
            let belt_line: number | undefined;
            if (from === null) {
                if (end.source === null) {
                    if (!has_unknown_entity) brings = [];
                } else if (end.source.target === "belt") {
                    belt_line = line_of_piece.get(end.source.entity_number);
                    if (belt_line !== undefined && stated_empty_lines.has(belt_line)) brings = [];
                    else if (belt_line !== undefined && !open_belt_lines.has(belt_line)) {
                        const line_items = items_of_line.get(belt_line);
                        if (line_items && line_items.size > 0) {
                            if (simulated) {
                                brings = line_items;
                                if (to !== null && lets !== undefined && ![...line_items].some(lets)) {
                                    extra = { from: null, to, lets, simulated: false, source_entity: belt_line, unsimulated_reason: "unsimulated-belt-item" };
                                }
                            }
                        }
                    }
                } else if (end.source.target === "machine") {
                    brings = machineProducts(end.source.entity_number);
                }
            }
            const unsim_source = end.source === null ? undefined : (belt_line ?? end.source.entity_number);
            const main: SupplyMove = {
                from,
                to,
                ...(brings !== undefined && { brings }),
                ...(lets !== undefined && { lets }),
                ...(!simulated && {
                    simulated: false,
                    ...(unsim_source !== undefined && { source_entity: unsim_source }),
                    ...(end.source?.target === "belt" && { unsimulated_reason: "unsimulated-belt-item" as const }),
                }),
            };
            return extra ? [main, extra] : [main];
        }),
        ...flows.drills.flatMap((d): SupplyMove[] => {
            if (d.target?.kind !== "chest") return [];
            const main: SupplyMove = { from: null, to: d.target.entity_number, ...(d.ore && { brings: [d.ore.item] }) };
            if (!d.ore || !quality_owners.has(d.entity_number)) return [main];
            const qi = ITEM_QUALITIES.indexOf(d.ore.item.quality);
            const higher = qi >= 0 ? ITEM_QUALITIES.slice(qi + 1).map(q => itemRef(d.ore!.item.name, q)) : [];
            return higher.length > 0
                ? [main, { from: null, to: d.target.entity_number, brings: higher, simulated: false, source_entity: d.entity_number, unsimulated_reason: "unsimulated-drill-item" }]
                : [main];
        }),
        ...flows.recyclers.flatMap((r): SupplyMove[] => {
            if (r.target?.kind !== "chest") return [];
            const brings = machineProducts(r.entity_number);
            return [{ from: null, to: r.target.entity_number, ...(brings !== undefined && { brings }) }];
        }),
    ];

    const loader_fed = new Set(world.pieces.flatMap(p => p.kind === "loader" && p.end === "input" && p.loader?.chest != null ? [p.loader.chest] : []));
    const recycler_targets = new Set(flows.recyclers.flatMap(r => r.target?.kind === "chest" ? [r.target.entity_number] : []));
    // Keep the simulator's more exact refusal from `validateConfig` ("Machine <id> places its results into infinity chest <id>. The clock generator cannot clock that yet.") and the rocket silo's continuous-removal message.
    const found = unsourcedContainers(containers, moves, named, spoilOf)
        .filter(({ id, kind }) => {
            const proto = world.entity(id)?.prototype;
            return !(kind === "nothing" && (proto === "rocket-silo" || (proto === "infinity-container" && recycler_targets.has(id))));
        })
        .map(({ id, kind, reason, source_entity }): UnsourcedChest => {
            const proto = world.entity(id)?.prototype;
            if (kind === "nothing" && at_most_only.has(id)) return { entity_number: id, kind, reason: "at-most" };
            if (reason !== undefined) return { entity_number: id, kind, reason, ...(source_entity !== undefined && { source_entity }) };
            const final_reason: ContainerSupplyReason | undefined = kind === "sourced" && loader_fed.has(id)
                ? "loader"
                : kind === "sourced" && proto === "infinity-container" ? "empty-infinity"
                    : kind === "sourced" && proto === "rocket-silo" ? "empty-silo" : undefined;
            return { entity_number: id, kind, ...(final_reason !== undefined && { reason: final_reason }) };
        })
        .sort((a, b) => byNumber(a.entity_number, b.entity_number));
    return found.length > 0 ? { unsourced_chests: found } : {};
}
