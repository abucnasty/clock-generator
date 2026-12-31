import { itemLabel } from "../../../data/item-ref";
import { sameItem } from "../../../data/item-ref";
import { type ItemRef } from "../../../data/item-ref";
import { exactCycleLcm } from "../../../config/setpoint-rate";
import type { Ratio } from "../../../entities/traits/ratio";
import Fraction, { fraction, gcdNumberSigned } from "../../../data-types/fraction";
import { Chest, Entity, EntityId, Inserter, Machine, MiningDrill, ReadableEntityRegistry } from "../../../entities";
import assert from "../../../common/assert";
import { MapExtended } from "../../../data-types";
import { CONTAINER_OUTPUT_PATH_REFUSAL } from "../../../config/errors";

export interface ItemTransfer {
    item_name: ItemRef;
    transfer_count: Fraction;
}

export interface EntityTransferCount {
    entity: Inserter | MiningDrill;
    item_transfers: ItemTransfer[];
    total_transfer_count: Fraction;
    /**
     * Hands a cycle the machine needs, ingredients and fuel together, before the fuel is rounded up to the fractions of a
     * hand the ingredients come in. Set on every inserter that loads a machine (it equals `total_transfer_count` where no
     * fuel is rounded); absent on the inserters that take the target output.
     */
    needed_transfer_count?: Fraction;
    items_per_count: number;
}

// ============================================================================
// Serializable transfer plan types (for UI)
// ============================================================================

export interface SerializableItemTransfer {
    item_name: ItemRef;
    /** Numerator of the transfer count fraction */
    numerator: number;
    /** Denominator of the transfer count fraction */
    denominator: number;
}

export interface SerializableEntityTransferCount {
    entity_id: string;
    entity_type: 'inserter' | 'drill';
    /** The id of the inserter or drill in the config */
    entity_number: number;
    item_transfers: SerializableItemTransfer[];
    items_per_count: number;
}

export interface SerializableTransferPlan {
    entities: SerializableEntityTransferCount[];
    /** The computed LCM before a period the planner set (`planningPeriodOf`) */
    computed_lcm: number;
}

export class EntityTransferCountMap extends MapExtended<EntityId, EntityTransferCount> {

    public static lcm = computeLCM
    public static divide = divideTransfers
    public static serialize = serializeTransferPlan

    public static fromEntries(entries: [EntityId, EntityTransferCount][]): EntityTransferCountMap {
        return new EntityTransferCountMap(entries);
    }

    constructor(entries?: readonly (readonly [EntityId, EntityTransferCount])[] | null) {
        super(entries);
    }
}

/**
 * The inserters that take a machine's product out of the build: onto a belt or into a chest. One that hands it to
 * another machine is planned by what that machine uses. When every inserter hands it to a machine, they all count.
 */
export function outputInsertersOf(machine: Machine, entity_registry: Pick<ReadableEntityRegistry, "getAll">): Inserter[] {
    if (machine.output.output_block === null) return [];
    const machine_ids = new Set(entity_registry.getAll().filter(Entity.isMachine).map(it => it.entity_id.id));
    const taking_from_it = entity_registry.getAll()
        .filter(Entity.isInserter)
        .filter(inserter => inserter.source.entity_id.id === machine.entity_id.id);
    const out_of_the_build = taking_from_it
        .filter(inserter => !machine_ids.has(inserter.sink.entity_id.id))
        .filter(inserter => inserter.filtered_items.size === 0 || inserter.filtered_items.has(machine.output.item_name));
    return out_of_the_build.length > 0 ? out_of_the_build : taking_from_it;
}

/**
 * How a machine's product leaves the build: through the inserters that take it out of the machine (`feeders`), and,
 * where those all put it into finite containers from which other inserters take it on to a belt or a chest (`takers`),
 * through those containers side by side. The takers are then the build's output inserters, as the feeders are otherwise.
 * The item is the machine's output, compared by equality; the kinds are the entities' types.
 */
export interface OutputPath {
    feeders: Inserter[];
    /** Empty where the feeders themselves take the product out of the build */
    containers: Chest[];
    takers: Inserter[];
}

export function outputPathOf(machine: Machine, entity_registry: Pick<ReadableEntityRegistry, "getAll">): OutputPath {
    const feeders = outputInsertersOf(machine, entity_registry);
    const item = machine.output.item_name;
    const all = entity_registry.getAll();
    const machine_ids = new Set(all.filter(Entity.isMachine).map(it => it.entity_id.id));
    const finite_chests = new Map(all.filter(Entity.isChest).filter(Chest.isFinite).map(it => [it.entity_id.id, it] as const));
    const takersOf = (chest_id: string) => all.filter(Entity.isInserter)
        .filter(inserter => inserter.source.entity_id.id === chest_id && !machine_ids.has(inserter.sink.entity_id.id))
        .filter(inserter => inserter.filtered_items.size === 0 || inserter.filtered_items.has(item));
    const containers = Array.from(new Set(feeders.map(it => it.sink.entity_id.id)))
        .filter(id => finite_chests.has(id) && takersOf(id).length > 0);
    if (containers.length === 0) {
        return { feeders, containers: [], takers: [] };
    }
    const taken_from = new Map(containers.map(id => [id, new Set(takersOf(id))]));
    const takers = all.filter(Entity.isInserter).filter(inserter => taken_from.get(inserter.source.entity_id.id)?.has(inserter));
    const onward = takers.some(taker => finite_chests.has(taker.sink.entity_id.id) && takersOf(taker.sink.entity_id.id).length > 0);
    if (feeders.some(it => !taken_from.has(it.sink.entity_id.id)) || onward) {
        throw new Error(`Machine ${machine.entity_id.number}: ${CONTAINER_OUTPUT_PATH_REFUSAL}`);
    }
    return { feeders, containers: containers.map(id => finite_chests.get(id)!), takers };
}

/**
 * The inserters that take the product out of the build at the end of the path, each with its part of what the machine
 * makes. The feeders share it evenly, and the takers of a container share evenly what its feeders put into it.
 */
export function outputPartsOf({ feeders, containers, takers }: OutputPath): { inserter: Inserter; part: Fraction }[] {
    if (containers.length === 0) return feeders.map(inserter => ({ inserter, part: fraction(1, feeders.length) }));
    return takers.map(inserter => {
        const container = inserter.source.entity_id.id;
        const filling = feeders.filter(it => it.sink.entity_id.id === container).length;
        const emptying = takers.filter(it => it.source.entity_id.id === container).length;
        return { inserter, part: fraction(filling, feeders.length * emptying) };
    });
}

/** The inserters whose drops are a machine's output of the build: the takers out of its containers, or its feeders */
export function buildOutputInsertersOf(machine: Machine, entity_registry: Pick<ReadableEntityRegistry, "getAll">): Inserter[] {
    return outputPartsOf(outputPathOf(machine, entity_registry)).map(({ inserter }) => inserter);
}

/** The inserters that take a result out of the container a machine places its results into */
export function resultTakersOf(machine: Machine, item: ItemRef, entity_registry: Pick<ReadableEntityRegistry, "getAll">): Inserter[] {
    const target_id = machine.result_target;
    return target_id === undefined ? [] : entity_registry.getAll().filter(Entity.isInserter)
        .filter(inserter => inserter.source.entity_id.id === target_id.id && inserter.filtered_items.has(item));
}

/**
 * The crafts of a machine that destroys an item it is brought from outside, `brought` of it: what it is brought over
 * what a craft uses of it less what a craft gives back of it into the machine, through its result target where the
 * inserters that take it out of there all bring it back (a recycler voiding iron ore uses 1 and gets 1/4 back: 4/3
 * crafts an ore brought)
 */
export function destroyedTargetCrafts(machine: Machine, entity_registry: Pick<ReadableEntityRegistry, "getAll">, item: ItemRef, brought: Fraction): Fraction {
    const name = `Machine ${machine.entity_id.number}`;
    const takers = resultTakersOf(machine, item, entity_registry);
    const returns_into_machine = takers.filter(inserter => inserter.sink.entity_id.id === machine.entity_id.id);
    assert(returns_into_machine.length === 0 || returns_into_machine.length === takers.length,
        `${name}: of the inserters that take ${itemLabel(item)} out of ${machine.result_target}, some bring it back and some take it elsewhere, which is not planned yet`);
    const returned = returns_into_machine.length === 0 ? fraction(0)
        : machine.outputs.find(output => sameItem(output.item_name, item))?.amount_per_craft ?? fraction(0);
    const used = fraction(machine.inputs.getOrThrow(item).ingredient.amount);
    assert(used.toDecimal() > returned.toDecimal(), `${name} gives back as much ${itemLabel(item)} as it uses: it destroys none`);
    return brought.divide(used.subtract(returned));
}

/**
 * The inserters that bring an item into a machine from outside the build: from an infinity chest that supplies it, whatever
 * is put there, or from another chest or a belt that the build does not put the item into (no inserter, no drill, and no
 * machine that places its results). A machine is always inside the build. `terminalOf` (build-graph.ts) has the same rule.
 */
export function insertersBringingIn(machine: Machine, item: ItemRef, entity_registry: Pick<ReadableEntityRegistry, "getAll">): Inserter[] {
    const all = entity_registry.getAll();
    const filled = new Set([
        ...all.filter(Entity.isInserter).filter(inserter => inserter.filtered_items.has(item)).map(inserter => inserter.sink.entity_id.id),
        ...all.filter(Entity.isDrill).filter(drill => sameItem(drill.item.name, item)).map(drill => drill.sink_id.id),
        ...all.filter(Entity.isMachine).filter(it => it.outputs.some(output => sameItem(output.item_name, item)))
            .flatMap(it => it.result_target === undefined ? [] : [it.result_target.id]),
    ]);
    for (const chest of all.filter(Entity.isChest).filter(Chest.isInfinityChest)) {
        if (chest.getItemFilters().some(it => sameItem(it, item))) filled.delete(chest.entity_id.id);
    }
    return all.filter(Entity.isInserter).filter(inserter => inserter.sink.entity_id.id === machine.entity_id.id
        && inserter.filtered_items.has(item) && !EntityId.isMachine(inserter.source.entity_id) && !filled.has(inserter.source.entity_id.id));
}

function divideTransfers(
    original: EntityTransferCountMap,
    output_cycles: Fraction
): EntityTransferCountMap {
    assert(output_cycles.get_denominator === 1, "Output cycles must be an integer");
    return EntityTransferCountMap.fromEntries(
        [...original].map(([id, value]) => {
            return [id, {
                entity: value.entity,
                item_transfers: value.item_transfers.map(it => ({
                    item_name: it.item_name,
                    transfer_count: it.transfer_count.divide(output_cycles)
                })),
                total_transfer_count: value.total_transfer_count.divide(output_cycles),
                needed_transfer_count: value.needed_transfer_count?.divide(output_cycles),
                items_per_count: value.items_per_count
            }]
        })
    );
}

function computeLCM(swing_counts: EntityTransferCountMap, ignored_items?: ItemRef[], exact?: Ratio): number {
    const all_transfers = [...swing_counts.values()].flatMap(it => it.item_transfers);
    const filtered = ignored_items && ignored_items.length > 0
        ? all_transfers.filter(it => !ignored_items.some(item => sameItem(item, it.item_name)))
        : all_transfers;
    const ratios = filtered.map(it => it.transfer_count);

    const denominators = ratios.map(it => it.get_denominator);

    if (exact) return denominators.reduce((multiple, d) => exactCycleLcm(multiple, d, exact), 1);
    return denominators.reduce((lcm, denominator) => lcm / gcdNumberSigned(lcm, denominator) * denominator, 1);
}

function serializeTransferPlan(
    swing_counts: EntityTransferCountMap,
    ignored_items?: ItemRef[],
    exact?: Ratio,
): SerializableTransferPlan {
    const entities: SerializableEntityTransferCount[] = [];
    swing_counts.forEach((count, entity_id) => {
        entities.push({
            entity_id: entity_id.id,
            entity_type: Entity.isInserter(count.entity) ? 'inserter' : 'drill',
            entity_number: entity_id.number,
            item_transfers: count.item_transfers.map(it => ({
                item_name: it.item_name,
                numerator: it.transfer_count.get_numerator,
                denominator: it.transfer_count.get_denominator,
            })),
            items_per_count: count.items_per_count,
        });
    });
    return {
        entities,
        computed_lcm: computeLCM(swing_counts, ignored_items, exact),
    };
}
