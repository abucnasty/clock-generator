import { isItemRef, sameItem, type ItemRef } from 'clock-generator/light';
import type { BeltTargetRate } from '@/utils/layoutBeltLabels';
import type { EditorEntity } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import type { OutputsByMachine } from './machineRates';

const UNKNOWN: BeltTargetRate = { kind: 'unknown' };

function itemKey(item: ItemRef): string {
    return `${item.name}:${item.quality ?? 'normal'}`;
}

function inserterOutputEntry(
    inserter: { filters?: readonly ItemRef[]; filter_mode?: string },
    outputs: readonly { item_name: ItemRef; rate_per_second: number }[],
): { item_name: ItemRef; rate_per_second: number } | null {
    if (outputs.length === 1) return outputs[0];
    const filters = inserter.filters?.filter(isItemRef) ?? [];
    if (filters.length === 0 || inserter.filter_mode === 'blacklist') return null;
    const matched = outputs.filter(entry => filters.some(filter => sameItem(filter, entry.item_name)));
    return matched.length === 1 ? matched[0] : null;
}

/**
 * Derives per-belt target flow rates strictly from `computeMachineTargetRates` outputs already
 * returned by the engine (one copy's rates). Never guesses splits across multiple output inserters,
 * drills, chests, external supply lanes, or shared belts with multiple copies; returns
 * `{ kind: 'combined', total }` when drops share an unknown lane split, and `{ kind: 'unknown' }`
 * whenever any contributing rate cannot be established.
 */
export function beltTargetRatesOf(
    entities: readonly EditorEntity[],
    facts: Pick<BuildFacts, 'beltOf'>,
    target_outputs: OutputsByMachine,
    copies = 1,
): ReadonlyMap<number, BeltTargetRate> {
    const result = new Map<number, BeltTargetRate>();
    if (target_outputs.size === 0) return result;

    const belts = new Map<number, { line: number; entity: Extract<EditorEntity, { kind: 'belt' }> }>();
    const inserters: Extract<EditorEntity, { kind: 'inserter' }>[] = [];
    const drills: Extract<EditorEntity, { kind: 'drill' }>[] = [];
    for (const entity of entities) {
        if (entity.kind === 'belt' && entity.id !== null && entity.row !== null && !belts.has(entity.id)) {
            const stated = facts.beltOf(entity);
            if (stated !== null) belts.set(entity.id, { line: stated.line, entity });
        } else if (entity.kind === 'inserter' && entity.row !== null) {
            inserters.push(entity);
        } else if (entity.kind === 'drill' && entity.row !== null) {
            drills.push(entity);
        }
    }

    // Count how many output inserters carry each (machine_id, item) across the build
    const output_counts = new Map<string, number>();
    for (const inserter of inserters) {
        const row = inserter.row!;
        if (row.source.type !== 'machine') continue;
        const outputs = target_outputs.get(row.source.id);
        if (outputs === undefined || outputs.length === 0) continue;
        const chosen = inserterOutputEntry(row, outputs);
        if (chosen === null) continue;
        const key = `${row.source.id}:${itemKey(chosen.item_name)}`;
        output_counts.set(key, (output_counts.get(key) ?? 0) + 1);
    }

    for (const [belt_id, { line, entity }] of belts) {
        const has_drill = drills.some(drill => drill.row!.target.type === 'belt' && drill.row!.target.id === belt_id);
        if (has_drill) { result.set(line, UNKNOWN); continue; }

        const incoming = inserters.filter(inserter => inserter.row!.sink.type === 'belt' && inserter.row!.sink.id === belt_id);
        if (incoming.length === 0) { result.set(line, UNKNOWN); continue; }

        const stated = facts.beltOf(entity);
        const row_lanes = entity.row?.lanes ?? [];
        const non_empty_lanes = row_lanes.filter(lane => lane.ingredient !== null);
        // `computeMachineTargetRates` gives one copy's output; do not show it as a shared multi-copy belt total.
        if (copies !== 1 && non_empty_lanes.some(lane => lane.sharing !== 'per_copy')) {
            result.set(line, UNKNOWN);
            continue;
        }

        let lane1: number | null = null;
        let lane2: number | null = null;
        let total = 0;
        let split_unknown = false;
        let failed = false;

        for (const inserter of incoming) {
            const row = inserter.row!;
            if (row.source.type !== 'machine') { failed = true; break; }
            const outputs = target_outputs.get(row.source.id);
            if (outputs === undefined || outputs.length === 0) { failed = true; break; }
            const chosen = inserterOutputEntry(row, outputs);
            if (chosen === null) { failed = true; break; }
            const count = output_counts.get(`${row.source.id}:${itemKey(chosen.item_name)}`) ?? 0;
            if (count !== 1) { failed = true; break; }

            total += chosen.rate_per_second;
            const drop_lane = row.sink.type === 'belt' ? row.sink.drop?.lane : undefined;
            if (drop_lane === undefined || stated === null) {
                split_unknown = true;
                continue;
            }
            const physical = stated.lanes.findIndex(lane => lane.at === drop_lane - 1);
            if (physical === 0) lane1 = (lane1 ?? 0) + chosen.rate_per_second;
            else if (physical === 1) lane2 = (lane2 ?? 0) + chosen.rate_per_second;
            else split_unknown = true;
        }

        if (failed) result.set(line, UNKNOWN);
        else if (split_unknown) result.set(line, { kind: 'combined', total });
        else result.set(line, { kind: 'lanes', lane1, lane2 });
    }

    return result;
}
