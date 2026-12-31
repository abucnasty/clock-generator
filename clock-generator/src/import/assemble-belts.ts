/** The rows of the belts: each lane's item, supply, end and sharing, and the tiles that the paste shows of a lane its takers share */
import type { BeltConfig, ChestConfig, InserterConfig } from '../config';
import { configuredPickupLaneLength } from '../common/belt-pickup-layout';
import type { FactorioData } from '../data/factorio-data-types';
import { sameItem, type ItemRef } from '../data/item-ref';
import { mergedOf, own } from './assemble-data';
import { entitiesByNumber, type BuildEntity } from './build-entity';
import { withExports } from './export-lanes';
import { filterLetsThrough, type BuildFlows, type InserterFilter } from './flows-helpers';
import { laneEndsAtHeadOf, type Based, type BuildGeometry, type PlaceOnPath } from './geometry-paths';
import type { BeltId, InserterId } from './ids';
import type { ImportInputs, SHARING_ANSWERS } from './outcome';
import { sinkItemsOf, type CutLaneRole } from './parts';
import { sharedLaneTilesOf } from './shared-lane-tiles';
import type { BuildWorld } from './world';

interface BeltRowContext {
    geometry: BuildGeometry;
    /** The place of each pickup's piece on the path of its line, where the line has one */
    paths: ReadonlyMap<number, PlaceOnPath>;
    /** The copies that the import is asked for */
    copies: number;
    answers: ImportInputs["answers"];
    /** What a saved build states for a lane, by `<line>:<lane>` */
    lane_values: ImportInputs["lane_values"];
    /** What a saved build states for a belt line, by its first piece */
    belt_overrides?: ImportInputs["belt_overrides"];
    /** The answer to the sharing question of a line, by its first piece */
    sharing_answer: ReadonlyMap<number, (typeof SHARING_ANSWERS)[number]>;
    cut_lanes: readonly CutLaneRole[];
    supplied_lanes: ReadonlySet<string>;
    /** Whether a lane of a line is asked how many items a second leave it */
    asksRate: (first: number, lane: number) => boolean;
    rates: ReadonlyMap<string, number>;
    by_products: ReadonlySet<string>;
}

/** Makes the row of a belt. A belt that an open question holds back comes with its place as the id. */
export function beltRowOf({ geometry, paths, copies, answers, lane_values, belt_overrides, sharing_answer, cut_lanes, supplied_lanes, asksRate, rates, by_products }: BeltRowContext): (belt: BeltId) => BeltConfig {
    const line_of = new Map(geometry.lines.map((line) => [line.first, line]));
    return (b) => {
        const lines = b.lines.map((n) => line_of.get(n)).filter((l): l is NonNullable<typeof l> => l !== undefined);
        const first = line_of.get(b.first_line) ?? lines[0];
        const pickups = lines.flatMap((l) => l.pickups);
        const flows_of_lines = lines.map((l) => l.flow_direction).filter((f): f is Based<number | null> => f !== null);
        const flow_values = flows_of_lines.map((f) => f.value);
        const flow = belt_overrides?.[b.first_line]?.flow_direction ?? (flow_values.length > 0 ? mergedOf<number | null>(flow_values, null) : null);
        const lanes = b.lanes.map((lane, index) => {
            const line = b.lane_lines?.[index] ?? null;
            const stated = line === null ? undefined : lane_values?.[`${b.first_line}:${line}`];
            const ingredient = stated?.item === undefined ? lane.ingredient : stated.item;
            const out: Record<string, unknown> = { ingredient, stack_size: stated?.stack_size ?? 1 };
            const asked = line !== null && lines.some((l) => asksRate(l.first, line));
            const takes = line !== null && cut_lanes.find(l => l.role === "takes" && l.lane === line && lines.some(b => b.first === l.line));
            if (ingredient !== null) {
                if (stated?.supply_rate !== undefined) {
                    out.supply_rate = stated.supply_rate;
                } else if (takes && supplied_lanes.has(`${takes.line}:${takes.lane}`)) {
                    // only a lane that shows a supply field takes a supply answer: not while its item waits for an answer, nor an
                    // empty lane, nor one whose item the selected pickup's filters block
                    const supply = Number(own(answers, `lane-supply:${takes.line}:${takes.lane}`));
                    if (Number.isFinite(supply) && supply > 0) out.supply_rate = supply;
                }
            }
            if (pickups.length > 0 && !asked) {
                // a lane that no pickup reaches was held back by a hood before the first of them
                const lane_ends = line === null ? [] : pickups.flatMap(p => laneEndsAtHeadOf(p, paths.get(p.piece))[line - 1]?.value ?? []);
                out.lane_end = { kind: line === null ? "unknown" : lane_ends.length === 0 ? "dead_end" : mergedOf(lane_ends, "unknown") };
            }
            if (line !== null) {
                const values = lines.map(l => {
                    const sharing = l.sharing[line - 1];
                    const inferred = (copies > 1 || geometry.copy_offset.value !== null) && sharing.basis !== "default";
                    return stated?.sharing ?? sharing_answer.get(l.first) ?? (inferred ? sharing.value : null);
                });
                if (values.every((v) => v !== null)) out.sharing = mergedOf(values, "shared");
            }
            return out;
        });
        return withExports({
            id: b.id,
            type: first.belt_type.value,
            ...(flow !== null && { flow_direction: flow }),
            lanes,
        } as unknown as BeltConfig, b, rates, by_products, lane_values);
    };
}

interface SharedLaneContext {
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    entities: readonly BuildEntity[];
    data: FactorioData;
    filters: ReadonlyMap<number, InserterFilter>;
    paths: ReadonlyMap<number, PlaceOnPath>;
    copies: number;
    /** The ids of the belt rows, in their order */
    belt_ids: readonly BeltId[];
    /** The rows of the inserters that the import keeps, and their ids in the same order */
    inserters: readonly InserterConfig[];
    inserter_ids: readonly InserterId[];
    chests: readonly ChestConfig[];
    machine_fuels?: ImportInputs["machine_fuels"];
}

/** Whether a chest takes the item, as the simulator's chests do. A vehicle or a silo takes any. */
function chestTakes(chest: ChestConfig | undefined, item: ItemRef): boolean {
    if (chest?.type === "buffer-chest") return sameItem(chest.item_filter, item);
    if (chest?.type === "infinity-chest") return chest.remove_unfiltered_items || chest.item_filter.some(({ item_name }) => sameItem(item_name, item));
    return chest !== undefined;
}

/**
 * The belt rows with the supply length and the underground entrances of each lane that takers share. A lane that leaves the
 * build as an export and one that each copy has to itself state neither.
 */
export function withSharedLaneTiles(belts: readonly BeltConfig[], context: SharedLaneContext): BeltConfig[] {
    const { world, geometry, flows, entities, data, filters, paths, copies, belt_ids, inserters, inserter_ids, chests, machine_fuels } = context;
    const build_entities = [...entitiesByNumber(entities).values()];
    const pickup_of = new Map(geometry.pickups.map(pickup => [pickup.inserter, pickup]));
    const chest_of = new Map(chests.map(chest => [chest.id, chest]));
    return belts.map((belt, belt_index) => {
        const arms = inserters.flatMap(({ source, sink }, index) => {
            const pickup = pickup_of.get(inserter_ids[index].entity_number);
            if (source.type !== "belt" || source.id !== belt.id || pickup === undefined) return [];
            const filter = filters.get(pickup.inserter);
            return [{ source, sink, pickup, filter, items: sinkItemsOf(pickup.inserter, geometry, flows, build_entities, data, filter, machine_fuels).items }];
        });
        const lanes = belt.lanes.map((lane, index) => {
            const line = belt_ids[belt_index].lane_lines?.[index];
            const item = lane.ingredient;
            if (line === undefined || item === null || lane.sharing === "per_copy" || "consumption_per_second" in lane) return lane;
            const takers = arms.flatMap(({ source, sink, pickup: { piece }, filter, items }) => {
                const place = paths.get(piece);
                // a hood holds the lane back before this inserter
                if (place !== undefined && place.midpoints[line - 1] === null) return [];
                if (!filterLetsThrough(filter, item) || !(items.has(item) || (sink.type === "chest" && chestTakes(chest_of.get(sink.id), item)))) return [];
                return [{ piece, lane: place?.lanes[line - 1] ?? line, length: configuredPickupLaneLength(source, index + 1) }];
            });
            if (takers.length < (copies > 1 ? 1 : 2)) return lane;
            const tiles = sharedLaneTilesOf(world, geometry, takers, copies > 1);
            return { ...lane, ...tiles };
        });
        return { ...belt, lanes } as BeltConfig;
    });
}
