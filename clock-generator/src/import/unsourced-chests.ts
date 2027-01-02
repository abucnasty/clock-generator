import { groupBy } from "../common/group-by";
import type { ChestConfig } from "../config";
import { decodedItemRef, slotFilterRowStanding } from "../config/chest-filters";
import {
    beltPickupMoves,
    higherQualitiesOf,
    infinitySupply,
    machinePossibleItems,
    PLAIN_SUPPLY,
    supplyOfChest,
    unsourcedContainers,
    type ContainerSupply,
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
    entity: BuildEntity,
    prototype: string,
    removes_cargo: boolean,
    item_names: ReadonlySet<string>,
    data: FactorioData,
): ContainerSupply {
    if (prototype === "car" || prototype === "cargo-wagon") {
        const type = prototype === "cargo-wagon" ? "cargo-wagon" : entity.prototype === "tank" ? "tank" : "car";
        return supplyOfChest(placedVehicleChest(entity, type, data), (type, quality) => scaledSlots(own(data.container, type), quality, data, Infinity));
    }
    if (prototype === "rocket-silo") return removes_cargo ? { kind: "nothing" } : { ...PLAIN_SUPPLY, when_empty: "empty-silo" };
    const chest = ofKind(entity, "chest");
    if (prototype === "infinity-container") {
        const rows = (chest?.infinity?.filters ?? []).flatMap(({ item: name, quality, count, mode }) => {
            const item = decodedItemRef(name, quality);
            return item === undefined ? [] : [{ item, count, mode }];
        });
        const supply = infinitySupply(rows, chest?.infinity?.remove_unfiltered_items === true);
        if (supply.kind !== "sourced") return supply;
        return chestOpenSlots(entity, data) > 0 ? supply : BLOCKED_SUPPLY;
    }
    if (chest && entity.prototype === "requester-chest") {
        const requested = requestsOf(chest, item_names);
        if (requested instanceof ItemSet && requested.size > 0) return { kind: "itself", gives: requested };
    }
    return chestOpenSlots(entity, data) > 0 ? PLAIN_SUPPLY : BLOCKED_SUPPLY;
}

/** The emptied containers of this view that the clock has no supply for, each with the reason */
export function unsourcedChestsOf(input: UnsourcedChestsInput): { unsourced_chests?: UnsourcedChest[] } {
    const {
        world, geometry, entity_of, flows, flows_data, inserter_filters, chest_overrides, omitted_supplies, omitted_supply_chests,
        stated_empty_lines, line_of_piece, left_out_inserters, held_inserters, not_clocked, quality_module_owners, data,
    } = input;
    const spoilOf = (name: string): string | undefined => own(data.item_prototype, name)?.spoil_result;
    const item_names = new Set(Object.keys(data.item));
    const loader_fed = new Set(world.pieces.flatMap(p => p.kind === "loader" && p.end === "input" && p.loader?.chest != null ? [p.loader.chest] : []));

    // Left out, as something else explains each: a linked chest has a note, a requester chest in `requester_blockers` keeps the
    // build partial, and a chest whose only use the chosen section does not need leaves with its inserter's note.
    const explained = new Set([...flows.requester_blockers.map(b => b.entity_number), ...omitted_supply_chests]);
    const containers = new Map<number, ContainerSupply>();
    for (const { kind, prototype, entity_number } of world.entities) {
        if (kind !== "chest" || prototype === null || prototype === "linked-container" || explained.has(entity_number)) continue;
        const supply = placedContainerSupply(entity_of.get(entity_number)!, prototype, chest_overrides?.[entity_number]?.remove_cargo === true, item_names, data);
        containers.set(entity_number, supply.kind === "sourced" && loader_fed.has(entity_number) ? { ...supply, when_empty: "loader" } : supply);
    }
    const chestOf = (end: { target: string; entity_number: number } | null) =>
        end?.target === "chest" && containers.has(end.entity_number) ? end.entity_number : null;

    const open_belt_lines = new Set(flows.questions.filter(q => q.type === "lane-item").map(q => q.subject.entity_number));
    const items_of_line = groupBy(flows.lanes.flatMap(({ line, items }) => items.map(item => ({ line, item }))), lane => lane.line);
    const machine_flows = new Map(flows.machines.map(m => [m.entity_number, m]));
    const machineProducts = (n: number): ItemRef[] | undefined => {
        const entity = entity_of.get(n);
        const flow = machine_flows.get(n);
        const recipe = flow?.recipe ?? ofKind(entity, "machine")?.recipe;
        if (!entity || !recipe) return undefined;
        const quality = (flow?.quality ?? ofKind(entity, "machine")?.recipe_quality ?? "normal") as ItemQuality;
        return machinePossibleItems(recipeItems(flows_data, recipe, "results", quality), recipeItems(flows_data, recipe, "ingredients", quality),
            own(data.crafting_machine, entity.prototype), spoilOf);
    };

    // A machine that waits for its recipe may bring anything: "Choose a recipe" is then the one problem to solve.
    const waiting_recipe = new Set((not_clocked ?? []).flatMap(({ entity_number, code }) =>
        code === "machine:no-recipe" || code === "furnace:no-product" || code === "circuit:wired-recipe" ? [entity_number] : []));
    const left_out_pickup = new Set(left_out_inserters.flatMap(({ entity_number, end }) => end === "pickup" && !held_inserters.has(entity_number) ? [entity_number] : []));
    const inserterMoves = ({ inserter, source, sink }: BuildGeometry["ends"][number]): SupplyMove[] => {
        // Not in the clock, each with its own note: an inserter that drops into nothing known, and one the chosen section does not need.
        if (sink === null || omitted_supplies.has(inserter)) return [];
        const filter = inserter_filters.get(inserter);
        const move: SupplyMove = { from: chestOf(source), to: chestOf(sink), ...(filter && { lets: item => filterLetsThrough(filter, item) }) };
        if (source === null) return [{ ...move, unsimulated: { reason: "unknown-source" } }];
        const n = source.entity_number;
        if (source.target === "belt") {
            const line = line_of_piece.get(n);
            if (line !== undefined && stated_empty_lines.has(line)) return [{ ...move, brings: [] }];
            if (left_out_pickup.has(inserter)) return [{ ...move, unsimulated: { reason: "unsimulated-belt-item", source_entity: line ?? n } }];
            const items = line === undefined || open_belt_lines.has(line) ? undefined : items_of_line.get(line)?.map(lane => lane.item);
            return items ? beltPickupMoves(move, items, line!) : [move];
        }
        return [{
            ...move,
            ...(source.target === "machine" && { brings: machineProducts(n) }),
            ...(left_out_pickup.has(inserter) && !waiting_recipe.has(n) && { unsimulated: { reason: "unsimulated-source", source_entity: n } }),
        }];
    };
    const quality_owners = new Set(quality_module_owners ?? []);
    const drillMoves = ({ entity_number, target, ore }: BuildFlows["drills"][number]): SupplyMove[] => {
        if (target.kind !== "chest") return [];
        const move: SupplyMove = { from: null, to: target.entity_number };
        if (!ore) return [move];
        const higher = quality_owners.has(entity_number) ? higherQualitiesOf(ore.item) : [];
        return [{ ...move, brings: [ore.item] }, { ...move, brings: higher, unsimulated: { reason: "unsimulated-drill-item", source_entity: entity_number } }];
    };
    const moves: SupplyMove[] = [
        ...[...geometry.ends].sort((a, b) => byNumber(a.inserter, b.inserter)).flatMap(inserterMoves),
        ...flows.drills.flatMap(drillMoves),
        ...flows.recyclers.flatMap(({ entity_number, target }) => target?.kind === "chest" ? [{ from: null, to: target.entity_number, brings: machineProducts(entity_number) }] : []),
    ];

    const slot_items = [...entity_of.values()].flatMap(entity => (ofKind(entity, "vehicle")?.inventory?.filters ?? []).flatMap(row => {
        const standing = slotFilterRowStanding(row);
        return standing.kind === "counts" ? [standing.item] : [];
    }));
    const named = [...[...inserter_filters.values()].flatMap(f => f.items), ...slot_items];

    // Two more exact refusals stand in place of this one: the page's for a rocket silo whose cargo is removed continuously, and that
    // of `validateConfig`, "Machine 1 places its results into infinity chest 2. The clock generator cannot clock that yet."
    const recycler_targets = new Set(flows.recyclers.flatMap(r => r.target?.kind === "chest" ? [r.target.entity_number] : []));
    const found = unsourcedContainers(containers, moves, named, spoilOf)
        .filter(({ id, kind }) => kind === "sourced" || (world.entity(id)?.prototype !== "rocket-silo" && !recycler_targets.has(id)))
        .map(({ id, ...rest }): UnsourcedChest => ({ entity_number: id, ...rest }))
        .sort((a, b) => byNumber(a.entity_number, b.entity_number));
    return found.length > 0 ? { unsourced_chests: found } : {};
}
