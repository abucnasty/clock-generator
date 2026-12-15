import { Config } from "../config";
import { EntityId } from "../entities/entity-id";
import { Recording } from "./recording";

export interface EntityMatch {
    /** recorded machine id -> config machine id */
    machines: Map<number, number>;
    /** recorded inserter id -> config inserter id */
    inserters: Map<number, number>;
    unmatched_recorded_machines: number[];
    unmatched_config_machines: number[];
    unmatched_recorded_inserters: number[];
    unmatched_config_inserters: number[];
}

/** The config machine id for a matched recording, or the recorded id when no match was requested. */
export function recordedMachineId(recorded_id: number, match?: EntityMatch): string | null {
    const id = match ? match.machines.get(recorded_id) : recorded_id;
    return id === undefined ? null : EntityId.forMachine(id).id;
}

type Endpoint = { type: "machine" | "belt" | "chest"; id: number };

const MAX_MACHINE_MAPPINGS = 5000;

function beltKey(lanes: { ingredient: string }[]): string {
    return Array.from(new Set(lanes.map(l => l.ingredient).filter(Boolean))).sort().join("|");
}

function beltItems(lanes: { ingredient: string }[]): Set<string> {
    return new Set(lanes.map(l => l.ingredient).filter(Boolean));
}

/**
 * Whether two item sets of a belt differ only in items the build puts on that belt itself: the same belt read before and after
 * a by-product reached it. A lane that is empty because the build has not filled it yet is not that, and is left to a longer warm-up.
 */
function differOnlyInDropped(a: Set<string>, b: Set<string>, dropped: Set<string>): boolean {
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    return small.size > 0 && [...small].every(item => large.has(item)) && [...large].every(item => small.has(item) || dropped.has(item));
}

function filterKey(filters: string[] | undefined): string {
    return Array.from(new Set(filters ?? [])).sort().join("|");
}

function permutations<T>(items: T[], size: number): T[][] {
    if (size === 0) return [[]];
    return items.flatMap((item, i) =>
        permutations([...items.slice(0, i), ...items.slice(i + 1)], size - 1).map(rest => [item, ...rest])
    );
}

function cartesian<T>(groups: T[][]): T[][] {
    return groups.reduce<T[][]>((acc, group) => acc.flatMap(prefix => group.map(item => [...prefix, item])), [[]]);
}

/**
 * Matches recorded entities to config entities by structure rather than id, because in-game
 * selection order rarely matches the order ids were assigned in the config.
 * Machines are matched by recipe; identical-recipe machines are disambiguated by whichever
 * assignment lets the most inserters (source, sink, items) line up. Large groups use their layout.
 */
export function matchRecordingToConfig(recording: Recording, config: Config): EntityMatch {
    const config_inserters = config.inserters.map((ins, index) => ({ ...ins, id: ins.id ?? index + 1 }));
    const configBeltLanes = config.belts.map(belt => [belt.id, belt.lanes.map(lane => ({ ingredient: lane.ingredient?.name ?? "" }))] as const);
    const config_belt_keys = new Map(configBeltLanes.map(([id, lanes]) => [id, beltKey(lanes)]));
    const recorded_belt_keys = new Map(recording.config.belts.map(b => [b.id, beltKey(b.lanes)]));
    const config_belt_items = new Map(configBeltLanes.map(([id, lanes]) => [id, beltItems(lanes)]));
    const recorded_belt_items = new Map(recording.configBeltLanes.map(([id, lanes]) => [id, beltItems(lanes)]));
    // what the build's own inserters drop on each belt, by what they are set to take
    const dropped_on_belt = new Map<number, Set<string>>();
    recording.config.inserters.forEach(inserter => {
        if (inserter.sink.type === "belt") {
            const items = dropped_on_belt.get(inserter.sink.id) ?? new Set<string>();
            (inserter.filters ?? []).forEach(item => items.add(item));
            dropped_on_belt.set(inserter.sink.id, items);
        }
    });

    const places = (machines: { id: number; position?: { x: number; y: number } }[] | undefined) =>
        new Map((machines ?? []).flatMap(machine => machine.position === undefined ? [] : [[machine.id, machine.position] as const]));
    const recorded_places = places(recording.config.machines as { id: number; position?: { x: number; y: number } }[]);
    const configured_places = places(config.machines);
    const recipes = Array.from(new Set(recording.machines.map(m => m.recipe)));
    const groups = recipes.map(recipe => {
        const recorded = recording.machines.filter(m => m.recipe === recipe).map(m => m.id);
        const configured = config.machines.filter(m => m.recipe === recipe).map(m => m.id);
        return { recorded, configured, size: Math.min(recorded.length, configured.length) };
    });

    // Count P(n, k) for each group without building any of its permutations.
    let mapping_count = 1;
    for (const { configured, size } of groups) {
        for (let i = 0; i < size && mapping_count <= MAX_MACHINE_MAPPINGS; i++) {
            mapping_count *= configured.length - i;
        }
    }

    const candidate_mappings: Map<number, number>[] = [];
    if (mapping_count <= MAX_MACHINE_MAPPINGS) {
        for (const choice of cartesian(groups.map(g => permutations(g.configured, g.size)))) {
            candidate_mappings.push(new Map(choice.flatMap((assigned, group_index) =>
                assigned.map((id, i) => [groups[group_index].recorded[i], id] as const))));
        }
    } else {
        const byPosition = (ids: number[], positions: typeof recorded_places) => {
            const placed = ids.map(id => ({ id, position: positions.get(id) }));
            return placed.every(machine => machine.position !== undefined)
                ? placed.sort((a, b) => a.position!.x - b.position!.x || a.position!.y - b.position!.y).map(machine => machine.id)
                : undefined;
        };
        const mapping = new Map<number, number>();
        for (const { recorded, configured, size } of groups) {
            const from = recorded.length === configured.length ? byPosition(recorded, recorded_places) : undefined;
            const to = from && byPosition(configured, configured_places);
            // A common translation keeps both sort orders. Partial layouts use the original index order.
            for (let i = 0; i < size; i++) mapping.set((to ? from! : recorded)[i], (to ?? configured)[i]);
        }
        candidate_mappings.push(mapping);
    }

    // a chest end is told by its type where both sides name it (a car from an infinity chest, which a recycler's inserters
    // both take from), else it is any chest
    const config_chest_types = new Map((config.chests ?? []).map(chest => [chest.id, chest.type as string]));
    const recorded_chest_types = new Map(((recording.config as { chests?: { id: number; type?: string }[] }).chests ?? [])
        .flatMap(chest => chest.type === undefined ? [] : [[chest.id, chest.type] as const]));
    const chestKey = (types: Map<number, string>, id: number, typed: boolean) => typed ? `chest:${types.get(id) ?? "unknown"}` : "chest";
    // an output belt is often empty when selected, so the sidecar can't export (or id) it; only belt sources need lane contents
    const configEndpointKey = (endpoint: Endpoint, role: "source" | "sink", typed: boolean): string => {
        if (endpoint.type === "machine") return `machine:${endpoint.id}`;
        if (endpoint.type === "belt") return role === "sink" ? "belt" : `belt:${config_belt_keys.get(endpoint.id) ?? endpoint.id}`;
        return chestKey(config_chest_types, endpoint.id, typed);
    };
    const recordedEndpointKey = (endpoint: Endpoint, role: "source" | "sink", machine_mapping: Map<number, number>, typed: boolean): string => {
        if (endpoint.type === "machine") return `machine:${machine_mapping.get(endpoint.id) ?? `unmapped-${endpoint.id}`}`;
        if (endpoint.type === "belt") return role === "sink" ? "belt" : `belt:${recorded_belt_keys.get(endpoint.id) ?? endpoint.id}`;
        return chestKey(recorded_chest_types, endpoint.id, typed);
    };

    const configKeys = (typed: boolean) => config_inserters.map(ins => ({
        id: ins.id,
        key: `${configEndpointKey(ins.source, "source", typed)}>${configEndpointKey(ins.sink, "sink", typed)}#${filterKey(ins.filters?.map(filter => filter.name))}`,
        unfiltered_key: `${configEndpointKey(ins.source, "source", typed)}>${configEndpointKey(ins.sink, "sink", typed)}`,
        has_filters: (ins.filters ?? []).length > 0,
    }));
    const config_keys_by_typing = { typed: configKeys(true), untyped: configKeys(false) };
    const recordedEndpoints = (ins: Recording["inserters"][number], mapping: Map<number, number>, typed: boolean): string =>
        `${recordedEndpointKey(ins.source, "source", mapping, typed)}>${recordedEndpointKey(ins.sink, "sink", mapping, typed)}`;
    const recordedKey = (ins: Recording["inserters"][number], mapping: Map<number, number>, typed: boolean): string => {
        const filters = recording.config.inserters[ins.id - 1]?.filters;
        return `${recordedEndpoints(ins, mapping, typed)}#${filterKey(filters)}`;
    };

    const assignInserters = (mapping: Map<number, number>): Map<number, number> => {
        const used = new Set<number>();
        const assigned = new Map<number, number>();
        // with the chests' types first, so that an inserter from a car is not taken for one from an infinity chest
        for (const typed of [true, false]) {
            const config_keys = typed ? config_keys_by_typing.typed : config_keys_by_typing.untyped;
            for (const ins of recording.inserters) {
                if (assigned.has(ins.id)) continue;
                const key = recordedKey(ins, mapping, typed);
                const match = config_keys.find(c => c.key === key && !used.has(c.id));
                if (match) {
                    used.add(match.id);
                    assigned.set(ins.id, match.id);
                }
            }
            // config inserters without filters pick up whatever their source offers, so match them on endpoints only
            for (const ins of recording.inserters) {
                if (assigned.has(ins.id)) continue;
                const endpoints = recordedEndpoints(ins, mapping, typed);
                const match = config_keys.find(c => !c.has_filters && c.unfiltered_key === endpoints && !used.has(c.id));
                if (match) {
                    used.add(match.id);
                    assigned.set(ins.id, match.id);
                }
            }
            // A belt is read by what lies on it, and a by-product reaches its lane only once the build runs (the seeds a machine puts
            // back on the belt that brings it nutrients): the same belt read earlier or later holds fewer or more items. An inserter
            // that takes from a belt whose items differ from the config belt's only in items the build's inserters drop on it, with
            // the same machine at the other end and the same filters, is that config inserter.
            for (const ins of recording.inserters) {
                if (assigned.has(ins.id) || ins.source.type !== "belt" || ins.sink.type === "belt") continue;
                const recorded_items = recorded_belt_items.get(ins.source.id);
                const sink = recordedEndpointKey(ins.sink, "sink", mapping, typed);
                const filters = filterKey(recording.config.inserters[ins.id - 1]?.filters);
                const match = config_inserters.find(c => !used.has(c.id) && c.source.type === "belt" && c.sink.type !== "belt"
                    && configEndpointKey(c.sink, "sink", typed) === sink
                    && (filterKey(c.filters?.map(filter => filter.name)) === filters || ((c.filters ?? []).length === 0 || filters === ""))
                    && recorded_items !== undefined
                    && differOnlyInDropped(recorded_items, config_belt_items.get(c.source.id) ?? new Set(), dropped_on_belt.get(ins.source.id) ?? new Set()));
                if (match) {
                    used.add(match.id);
                    assigned.set(ins.id, match.id);
                }
            }
            // a build's inserter often has no filters set where the config names what it takes: with no filtered
            // inserter on the same endpoints left to take, it is that config inserter
            for (const ins of recording.inserters) {
                if (assigned.has(ins.id)) continue;
                const recorded_filters = recording.config.inserters[ins.id - 1]?.filters ?? [];
                if (recorded_filters.length > 0) continue;
                const endpoints = recordedEndpoints(ins, mapping, typed);
                const match = config_keys.find(c => c.has_filters && c.unfiltered_key === endpoints && !used.has(c.id));
                if (match) {
                    used.add(match.id);
                    assigned.set(ins.id, match.id);
                }
            }
        }
        return assigned;
    };

    // Machines of a recipe that stand alike in the structure (the four assemblers of a unit fed by one foundry) match in every
    // order. Where the build and the config both give the machines' places, the order that keeps the same layout is the one
    // taken: the places differ by one shift (the build stands somewhere else), and the order with the least left over after it wins.
    const layoutError = (mapping: Map<number, number>): number => {
        const pairs = Array.from(mapping, ([recorded, configured]) => [recorded_places.get(recorded), configured_places.get(configured)] as const)
            .filter((pair): pair is readonly [{ x: number; y: number }, { x: number; y: number }] => pair[0] !== undefined && pair[1] !== undefined);
        if (pairs.length < 2) return 0;
        const shift = { x: 0, y: 0 };
        for (const [recorded, configured] of pairs) { shift.x += (recorded.x - configured.x) / pairs.length; shift.y += (recorded.y - configured.y) / pairs.length; }
        return pairs.reduce((sum, [recorded, configured]) => sum + (recorded.x - configured.x - shift.x) ** 2 + (recorded.y - configured.y - shift.y) ** 2, 0);
    };
    let best_mapping = candidate_mappings[0] ?? new Map<number, number>();
    let best_inserters = assignInserters(best_mapping);
    let best_error = layoutError(best_mapping);
    for (const mapping of candidate_mappings.slice(1)) {
        const inserters = assignInserters(mapping);
        const error = layoutError(mapping);
        if (inserters.size > best_inserters.size || (inserters.size === best_inserters.size && error < best_error - 1e-9)) {
            best_mapping = mapping;
            best_inserters = inserters;
            best_error = error;
        }
    }

    const mapped_config_machines = new Set(best_mapping.values());
    const mapped_config_inserters = new Set(best_inserters.values());
    return {
        machines: best_mapping,
        inserters: best_inserters,
        unmatched_recorded_machines: recording.machines.map(m => m.id).filter(id => !best_mapping.has(id)),
        unmatched_config_machines: config.machines.map(m => m.id).filter(id => !mapped_config_machines.has(id)),
        unmatched_recorded_inserters: recording.inserters.map(i => i.id).filter(id => !best_inserters.has(id)),
        unmatched_config_inserters: config_inserters.map(i => i.id).filter(id => !mapped_config_inserters.has(id)),
    };
}
