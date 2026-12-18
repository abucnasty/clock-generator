import { sameRecipe } from 'clock-generator/light';
import { sameItem, type ItemRef } from "clock-generator/light";
import type { InserterCoverageIssue, InserterFixOption } from 'clock-generator/browser';
import { ChestType } from 'clock-generator/light';
import { DROP_BELT_READ_ONLY, effectiveInserterStackSize, hasImportedBeltDrops } from '../inserterMetadata';
import { entityLabel } from '../entityLabel';
import { nextId } from './edits';
import {
    BELT_FORM_DEFAULT_STACK_SIZE,
    BELT_FORM_DEFAULT_TYPE,
    beltBufferItemOf,
    type BeltFormData,
    type ConfigFormData,
    type InfinityChestFormData,
    type InserterFormData,
} from './formData';

/** The most common belt type of the form, for a belt the fix adds */
function inferBeltType(prev: ConfigFormData): BeltFormData['type'] {
    if (prev.belts.length === 0) return BELT_FORM_DEFAULT_TYPE;
    const counts = new Map<string, number>();
    for (const belt of prev.belts) {
        counts.set(belt.type, (counts.get(belt.type) ?? 0) + 1);
    }
    let best: BeltFormData['type'] = BELT_FORM_DEFAULT_TYPE;
    let max = 0;
    for (const [type, count] of counts) {
        if (count > max) { max = count; best = type as BeltFormData['type']; }
    }
    return best;
}

/** The most common inserter stack size of the form, for an inserter the fix adds */
function inferStackSize(prev: ConfigFormData): number {
    if (prev.inserters.length === 0) return BELT_FORM_DEFAULT_STACK_SIZE;
    const counts = new Map<number, number>();
    for (const ins of prev.inserters) {
        const size = effectiveInserterStackSize(ins);
        if (Number.isFinite(size)) counts.set(size, (counts.get(size) ?? 0) + 1);
    }
    let best = BELT_FORM_DEFAULT_STACK_SIZE;
    let max = 0;
    for (const [size, count] of counts) {
        if (count > max) { max = count; best = size; }
    }
    return best;
}

/** Whether an inserter's filters leave the item out: a whitelist without it, or a blacklist with it; no filters take every item */
function filtersExclude(inserter: Pick<InserterFormData, 'filters' | 'filter_mode'>, item: ItemRef): boolean {
    const filters = inserter.filters?.filter(Boolean) ?? [];
    if (filters.length === 0) return false;
    return inserter.filter_mode === 'blacklist' ? filters.some(entry => sameItem(entry, item)) : !filters.some(entry => sameItem(entry, item));
}

/** A repair may be clicked again while the debounced coverage result still describes the old form. */
function hasItemConnection(config: ConfigFormData, issue: InserterCoverageIssue, item: ItemRef): boolean {
    return config.inserters.some(inserter => {
        const input = issue.kind === 'missing_input_inserter';
        const machine = input ? inserter.sink : inserter.source;
        const endpoint = input ? inserter.source : inserter.sink;
        if (machine.type !== 'machine' || machine.id !== issue.machine_id) return false;
        // an empty infinity chest that a belt pickup fills holds the belt's one item; the inserter's filters, in their mode, let it through or not
        const buffer = endpoint.type === 'chest' ? config.chests.find(chest => chest.id === endpoint.id) : undefined;
        const held = buffer ? beltBufferItemOf(buffer, config) : null;
        if (held !== null) return sameItem(held, item) && !filtersExclude(inserter, item);
        if (inserter.source.type === 'belt' ? filtersExclude(inserter, item) : inserter.filters?.length && !inserter.filters.some(entry => sameItem(entry, item))) return false;
        if (endpoint.type === 'belt') return config.belts.some(belt => belt.id === endpoint.id && belt.lanes.some(lane => sameItem(lane.ingredient, item)));
        if (endpoint.type === 'chest') return config.chests.some(chest => chest.id === endpoint.id && (chest.type === ChestType.BUFFER_CHEST
            ? sameItem(chest.item_filter, item) : chest.type === ChestType.INFINITY_CHEST
                ? (!input && chest.remove_unfiltered_items) || chest.item_filter.some(filter => sameItem(filter.item_name, item) && (!input || filter.request_count > 0))
                // a container holds mixed items: any item, as the engine's coverage check takes it
                : true));
        return false;
    });
}

/** Why an offered repair cannot change this build's imported geometry. */
export function inserterFixProblem(config: Pick<ConfigFormData, 'inserters' | 'belts'>, fix: InserterFixOption, issue?: InserterCoverageIssue): string | null {
    const belt_id = fix.type === 'fill_empty_lane' ? fix.belt_id
        : fix.type === 'existing_connection' && fix.endpoint_type === 'belt' && issue?.kind === 'missing_output_inserter' ? fix.endpoint_id : null;
    return belt_id !== null && config.belts.some(belt => belt.id === belt_id)
        && hasImportedBeltDrops(config.inserters, belt_id)
        ? `${entityLabel('belt', belt_id)}: ${DROP_BELT_READ_ONLY}` : null;
}

/** Adds the inserter, belt lane, belt or chest that the chosen fix calls for. */
export function applyInserterFix(
    prev: ConfigFormData,
    issue: InserterCoverageIssue,
    fix: InserterFixOption,
): ConfigFormData {
    if (inserterFixProblem(prev, fix, issue)) return prev;
    if (fix.type === 'review_filters') return prev;
    if (!prev.machines.some(machine => machine.id === issue.machine_id && sameRecipe(machine.recipe, issue.recipe))) return prev;
    if (fix.type === 'existing_connection') {
        const entities = fix.endpoint_type === 'machine' ? prev.machines : fix.endpoint_type === 'belt' ? prev.belts : prev.chests;
        if (!entities.some(entity => entity.id === fix.endpoint_id) || !prev.machines.some(machine => machine.id === issue.machine_id)) return prev;
        const endpoint = { type: fix.endpoint_type, id: fix.endpoint_id };
        const machine = { type: 'machine' as const, id: issue.machine_id };
        const source = issue.kind === 'missing_input_inserter' ? endpoint : machine;
        const sink = issue.kind === 'missing_input_inserter' ? machine : endpoint;
        if (prev.inserters.some(ins => ins.source.type === source.type && ins.source.id === source.id && ins.sink.type === sink.type && ins.sink.id === sink.id)) return prev;
        return { ...prev, inserters: [...prev.inserters, {
            id: nextId(prev, 'inserters'), _uuid: crypto.randomUUID(), source, sink, stack_size: inferStackSize(prev),
        }] };
    }
    // ── machine → machine inserter (highest priority, no new belt/chest) ─
    if (fix.type === 'machine_to_machine') {
        if (!prev.machines.some(machine => machine.id === fix.source_machine_id)
            || prev.inserters.some(inserter => inserter.source.type === 'machine' && inserter.source.id === fix.source_machine_id
                && inserter.sink.type === 'machine' && inserter.sink.id === issue.machine_id)) return prev;
        const stack_size = inferStackSize(prev);
        const new_inserter: InserterFormData = {
            id: nextId(prev, 'inserters'),
            _uuid: crypto.randomUUID(),
            source: { type: 'machine', id: fix.source_machine_id },
            sink: { type: 'machine', id: issue.machine_id },
            stack_size,
        };
        return {
            ...prev,
            inserters: [...prev.inserters, new_inserter],
        };
    }

    // ── the item on the empty lane of a belt that feeds the machine (input only, no new inserter needed) ─
    if (fix.type === 'fill_empty_lane') {
        const belt_idx = prev.belts.findIndex((b) => b.id === fix.belt_id);
        const empty = belt_idx === -1 ? -1 : prev.belts[belt_idx].lanes.findIndex(lane => lane.ingredient === null);
        if (empty === -1) return prev;
        const belt = prev.belts[belt_idx];
        const lanes = [...belt.lanes] as BeltFormData['lanes'];
        lanes[empty] = { ...lanes[empty], ingredient: fix.item_name };
        return {
            ...prev,
            belts: prev.belts.map((b, i) => (i === belt_idx ? { ...belt, lanes } : b)),
        };
    }

    const inferred_stack_size = inferStackSize(prev);

    // ── new belt + new inserter ───────────────────────────────────────
    if (fix.type === 'new_belt') {
        if (hasItemConnection(prev, issue, fix.item_name)) return prev;
        const new_belt_id = nextId(prev, 'belts');
        const new_belt: BeltFormData = {
            id: new_belt_id,
            _uuid: crypto.randomUUID(),
            type: inferBeltType(prev),
            // a belt the machine takes from carries the item on lane 1; one it drops onto, on both lanes (no drop spot)
            lanes: [
                { ingredient: fix.item_name, stack_size: BELT_FORM_DEFAULT_STACK_SIZE },
                { ingredient: issue.kind === 'missing_input_inserter' ? null : fix.item_name, stack_size: BELT_FORM_DEFAULT_STACK_SIZE },
            ],
        };
        const new_inserter: InserterFormData = issue.kind === 'missing_input_inserter'
            ? { id: nextId(prev, 'inserters'), _uuid: crypto.randomUUID(), source: { type: 'belt', id: new_belt_id }, sink: { type: 'machine', id: issue.machine_id }, stack_size: inferred_stack_size }
            : { id: nextId(prev, 'inserters'), _uuid: crypto.randomUUID(), source: { type: 'machine', id: issue.machine_id }, sink: { type: 'belt', id: new_belt_id }, stack_size: inferred_stack_size };
        return {
            ...prev,
            belts: [...prev.belts, new_belt],
            inserters: [...prev.inserters, new_inserter],
        };
    }

    // ── infinity chest + new inserter ────────────────────────────────
    if (fix.type === 'infinity_chest') {
        if (hasItemConnection(prev, issue, fix.item_name)) return prev;
        const new_chest_id = nextId(prev, 'chests');
        const new_chest: InfinityChestFormData = {
            type: ChestType.INFINITY_CHEST,
            id: new_chest_id,
            _uuid: crypto.randomUUID(),
            item_filter: issue.kind === 'missing_input_inserter' ? [{ item_name: fix.item_name, request_count: 100 }] : [],
            ...(issue.kind === 'missing_output_inserter' && { remove_unfiltered_items: true }),
        };
        const new_inserter: InserterFormData = issue.kind === 'missing_input_inserter'
            ? { id: nextId(prev, 'inserters'), _uuid: crypto.randomUUID(), source: { type: 'chest', id: new_chest_id }, sink: { type: 'machine', id: issue.machine_id }, stack_size: inferred_stack_size }
            : { id: nextId(prev, 'inserters'), _uuid: crypto.randomUUID(), source: { type: 'machine', id: issue.machine_id }, sink: { type: 'chest', id: new_chest_id }, stack_size: inferred_stack_size };
        return {
            ...prev,
            chests: [...prev.chests, new_chest],
            inserters: [...prev.inserters, new_inserter],
        };
    }

    return prev;
}
