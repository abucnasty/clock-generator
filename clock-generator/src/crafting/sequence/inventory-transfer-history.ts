import { ItemMap, type ItemRef } from "../../data/item-ref";
import { computeSimulationMode, SimulationMode } from "./simulation-mode";
import { InventoryTransfer } from "./inventory-transfer";
import { Duration, MapExtended, OpenRange } from "../../data-types";
import { assertIsMachine, Entity, EntityId, Inserter, ReadableEntityRegistry } from "../../entities";
import { EntityTransferCount, EntityTransferCountMap } from "./cycle/swing-counts";

export class InventoryTransferHistory extends MapExtended<EntityId, InventoryTransfer[]> {

    public static mergeOverlappingRanges(history: InventoryTransferHistory, overlap_threshold: number = 1): InventoryTransferHistory {
        const merged = mergeOverlappingRanges(history.getAllTransfers(), overlap_threshold);
        return new InventoryTransferHistory(merged);
    }

    public static correctNegativeOffsets(history: InventoryTransferHistory): InventoryTransferHistory {
        const offset = correctNegativeOffsets(history.getAllTransfers());
        return new InventoryTransferHistory(offset);
    }

    public static removeDuplicateEntities(history: InventoryTransferHistory): InventoryTransferHistory {
        const merged_entities = new Map<string, EntityId[]>();
        const deduplicated = deduplicateEntityTransfers(history.getAllTransfers(), merged_entities);
        const result = new InventoryTransferHistory(deduplicated);
        result.merged_entities = merged_entities;
        return result;
    }

    public static trimEndsToAvoidBackSwingWakeLists(
        history: InventoryTransferHistory,
        entity_registry: ReadableEntityRegistry,
        entity_transfer_count_map: EntityTransferCountMap,
        window_cycle_ticks?: number,
    ): InventoryTransferHistory {
        const trimmed: Map<EntityId, InventoryTransfer[]> = new Map();

        history.getAllTransfers().forEach((transfers, entity_id) => {
            const entity = entity_registry.getEntityByIdOrThrow(entity_id);
            if (!Entity.isInserter(entity)) {
                trimmed.set(entity_id, transfers);
                return;
            }
            const source_entity = entity_registry.getEntityByIdOrThrow(entity.source.entity_id);
            // a belt-fed inserter's transfers stay whole here: its per-item ranges interleave into one window, whose
            // end windowsFromHistory pulls back one rotation (trimming the ranges would cut the window apart inside)
            if (Entity.isBelt(source_entity)) {
                trimmed.set(entity_id, transfers);
                return;
            }

            // an inserter that is not in the plan (one that only takes by-products away) has no swing count to trim by
            if (!entity_transfer_count_map.has(entity_id)) {
                trimmed.set(entity_id, transfers);
                return;
            }

            // Skip trimming for inserters that drop to chests (not counted in entity_transfer_count_map)
            const sink_entity = entity_registry.getEntityByIdOrThrow(entity.sink.entity_id);
            if (Entity.isChest(sink_entity)) {
                trimmed.set(entity_id, transfers);
                return;
            }

            const last_swing_offset = computeLastSwingOffsetDuration(
                source_entity,
                entity,
                entity_transfer_count_map.getOrThrow(entity_id)
            );

            const trimmed_transfers: InventoryTransfer[] = transfers.flatMap(transfer => {
                const original_range = transfer.tick_range;
                const trimmed_range = OpenRange.from(
                    original_range.start_inclusive,
                    original_range.end_inclusive + last_swing_offset.ticks
                );
                const in_run: InventoryTransfer = {
                    item_name: transfer.item_name,
                    tick_range: trimmed_range,
                    amount: transfer.amount,
                };
                if (transfer.pickup_tick_before_run === undefined || window_cycle_ticks === undefined) {
                    return [in_run];
                }
                // A swing in flight when the run started was picked up at the end of the window cycle before. The run
                // repeats every window cycle, so that pickup needs a window at the end of this one, up to where the part
                // of the swing inside the run takes over.
                const wrapped_start = transfer.pickup_tick_before_run + window_cycle_ticks;
                const before_run: InventoryTransfer = {
                    item_name: transfer.item_name,
                    tick_range: OpenRange.from(
                        wrapped_start,
                        Math.max(wrapped_start, Math.min(trimmed_range.end_inclusive + window_cycle_ticks, original_range.start_inclusive + window_cycle_ticks - 1)),
                    ),
                    amount: 0,
                };
                return [in_run, before_run];
            }).filter(transfer => transfer.tick_range.duration().ticks > 0 || transfer.amount === 0 && transfer.tick_range.duration().ticks >= 0);

            trimmed.set(entity_id, trimmed_transfers);
        })
        return new InventoryTransferHistory(trimmed);
    }

    constructor(
        transfers: Map<EntityId, InventoryTransfer[]> = new Map()
    ) {
        super(Array.from(transfers.entries()));
    }

    /** The entities removeDuplicateEntities left out, by the id of the entity that stands for them */
    public merged_entities: ReadonlyMap<string, EntityId[]> = new Map();

    /** Off during prepare and warmup, whose transfers are cleared before the measured run anyway */
    public recording = true;

    /** Ticks the tick provider was moved back by when the recorded run started, i.e. how long the warm up ran */
    public ticks_before_run = 0;

    public getAllTransfers(): ReadonlyMap<EntityId, InventoryTransfer[]> {
        const copy = new Map();
        this.forEach((value, key) => {
            copy.set(key, [...value.map(it => ({ ...it }))]);
        });
        return copy;
    }
}

function mergeOverlappingRanges(original: ReadonlyMap<EntityId, InventoryTransfer[]>, overlap_threshold: number = 1): Map<EntityId, InventoryTransfer[]> {
    const result: Map<EntityId, InventoryTransfer[]> = new Map();

    original.forEach((ranges, entity_id) => {

        const by_item = new ItemMap<InventoryTransfer[]>()

        ranges.forEach(it => {
            const transfers = by_item.get(it.item_name)
            if (transfers === undefined) {
                by_item.set(it.item_name, [it])
            } else {
                transfers.push(it)
            }
        })

        by_item.forEach((ranges, item_name) => {
            const merged_ranges: OpenRange[] = OpenRange.reduceRanges(ranges.map(it => it.tick_range), overlap_threshold)
            // The merged ranges are in order and apart, and every transfer lies inside one of them, so a transfer
            // belongs to the last merged range that starts at or before it. Finding it by bisection keeps the cost of
            // a history of n transfers at n log n (every run of a long window cycle records tens of thousands).
            const amounts: number[] = merged_ranges.map(() => 0)
            const pickups_before_run: (number | undefined)[] = merged_ranges.map(() => undefined)
            ranges.forEach(transfer => {
                let low = 0
                let high = merged_ranges.length - 1
                while (low < high) {
                    const middle = (low + high + 1) >> 1
                    if (merged_ranges[middle].start_inclusive <= transfer.tick_range.start_inclusive) {
                        low = middle
                    } else {
                        high = middle - 1
                    }
                }
                amounts[low] += transfer.amount
                const pickup = transfer.pickup_tick_before_run
                if (pickup !== undefined) {
                    const earliest = pickups_before_run[low]
                    pickups_before_run[low] = earliest === undefined ? pickup : Math.min(earliest, pickup)
                }
            })
            const merged: InventoryTransfer[] = merged_ranges.map((tick_range, index) => ({
                item_name,
                tick_range,
                amount: amounts[index],
                pickup_tick_before_run: pickups_before_run[index],
            }))
            const existing_ranges = result.get(entity_id) ?? []
            result.set(entity_id, existing_ranges.concat(merged))
        })
    })

    return result
}

function correctNegativeOffsets(original: ReadonlyMap<EntityId, InventoryTransfer[]>): Map<EntityId, InventoryTransfer[]> {
    const result: Map<EntityId, InventoryTransfer[]> = new Map();

    let minimum_tick = Infinity;
    Array.from(original.values()).flat().forEach(transfer => {
        minimum_tick = Math.min(minimum_tick, transfer.tick_range.start_inclusive);
    })

    const offset = minimum_tick - 1

    original.forEach((ranges, entity_id) => {
        const corrected_ranges: InventoryTransfer[] = ranges.map(it => {
            return {
                item_name: it.item_name,
                tick_range: OpenRange.from(
                    it.tick_range.start_inclusive - offset,
                    it.tick_range.end_inclusive - offset,
                ),
                amount: it.amount,
                pickup_tick_before_run: it.pickup_tick_before_run === undefined ? undefined : it.pickup_tick_before_run - offset,
            }
        })
        result.set(entity_id, corrected_ranges)
    })
    return result;
}

/**
 * if two entities have the exact same transfer ranges and items, we can reduce them to one entity. The planned
 * entities of a clock all carry the same name here (see exportClock): they share a combinator whatever they carry.
 */
function deduplicateEntityTransfers(
    transfers: ReadonlyMap<EntityId, InventoryTransfer[]>,
    merged_entities: Map<string, EntityId[]>,
): Map<EntityId, InventoryTransfer[]> {
    const items = new ItemMap<number>();
    return deduplicateTransfers(transfers, (list) => list.map(({ item_name, tick_range }) => {
        const index = items.get(item_name) ?? items.size;
        items.set(item_name, index);
        return [index, tick_range.start_inclusive, tick_range.end_inclusive];
    }), merged_entities);
}

export interface WindowTransferHistory {
    getAllTransfers(): ReadonlyMap<EntityId, readonly Pick<InventoryTransfer, "tick_range">[]>;
    merged_entities: ReadonlyMap<string, EntityId[]>;
}

export function windowHistoryOf(windows: ReadonlyMap<EntityId, OpenRange[]>,
    separate_items: ReadonlyMap<string, readonly ItemRef[] | undefined>): WindowTransferHistory {
    const items = new ItemMap<number>();
    const merged_entities = new Map<string, EntityId[]>();
    const deduplicated = deduplicateTransfers(windows, (ranges, id) => {
        const carried = separate_items.get(id.id);
        const group = carried?.map(item => {
            const index = items.get(item) ?? items.size;
            items.set(item, index);
            return index;
        }).sort((a, b) => a - b);
        // a drill and an inserter in the same windows of the user's are on combinators of their own, which name their kind
        const key = separate_items.has(id.id) ? [EntityId.isDrill(id), group ?? id.id] : null;
        return ranges.map(range => [key, range.start_inclusive, range.end_inclusive]);
    }, merged_entities);
    const transfers = new Map([...deduplicated].map(([id, ranges]) => [id, ranges.map(tick_range => ({ tick_range }))]));
    return { getAllTransfers: () => transfers, merged_entities };
}

function deduplicateTransfers<T>(transfers: ReadonlyMap<EntityId, T[]>, signatureRows: (values: T[], id: EntityId) => readonly unknown[],
    merged_entities: Map<string, EntityId[]>): Map<EntityId, T[]> {
    const result = new Map<EntityId, T[]>();

    const seen_transfer_signatures: Map<string, EntityId> = new Map();

    transfers.forEach((transfer_list, entity_id) => {
        // create a signature for the transfer list
        const signature = JSON.stringify(signatureRows(transfer_list, entity_id).map(row => JSON.stringify(row)).sort());

        if (!seen_transfer_signatures.has(signature)) {
            seen_transfer_signatures.set(signature, entity_id);
            result.set(entity_id, transfer_list);
        } else {
            // duplicate found, skip adding this entity
            const kept = seen_transfer_signatures.get(signature)!;
            merged_entities.set(kept.id, (merged_entities.get(kept.id) ?? []).concat(entity_id));
        }
    });

    return result;
}


function computeLastSwingOffsetDuration(
    source_entity: Entity,
    inserter: Inserter,
    entity_transfer_count: EntityTransferCount
): Duration {
    if (Entity.isChest(source_entity)) {
        const animation = inserter.animation
        const offset = animation.rotation.ticks
        return Duration.ofTicks(-1 * offset);
    }
    assertIsMachine(source_entity)
    const source_machine = source_entity;
    const mode = computeSimulationMode(source_machine, inserter, entity_transfer_count);
    if (mode === SimulationMode.NORMAL) {
        const animation = inserter.animation
        const offset = animation.rotation.ticks
        return Duration.ofTicks(-1 * offset);
    }

    if (mode === SimulationMode.PREVENT_DESYNCS || mode === SimulationMode.LOW_INSERTION_LIMITS) {
        return Duration.zero
    }
    return Duration.zero;
}
