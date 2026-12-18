import { entityLabel } from './entityLabel';
import type { ResearchBlock } from 'clock-generator/browser';
import { isItemRef, ItemSet, itemLabel, outputLinesAtSetpoint, refusedOutputLines, remapSplitterFeeds, type ItemRef } from 'clock-generator/light';
import { sanitizePickupPathPositions, type ConfigFormData } from './configForm/formData';
import type { TargetValues } from './pasteTarget';
import type { PastedEntities } from '../worker/types';

export type PasteCategory = 'machines' | 'drills' | 'inserters' | 'belts' | 'chests';
export interface ImportSelections extends Record<PasteCategory, boolean> { target: boolean }
/** An explicit split supplies complete lists, including an empty list that replaces a selected category. */
type PastePolicy = 'selected-parts' | 'complete-candidate';
export interface PasteReferenceWarning {
    owner_type: 'inserter' | 'drill';
    owner_id: number;
    slot: 'source' | 'sink' | 'target';
    endpoint_type: 'machine' | 'belt' | 'chest';
    endpoint_id: number;
    direction: 'incoming-to-retained' | 'retained-to-replaced';
    destination_exists: boolean;
}
const categories: PasteCategory[] = ['machines', 'drills', 'inserters', 'belts', 'chests'];
const endpoint_category = { machine: 'machines', belt: 'belts', chest: 'chests' } as const;
const replacesCategory = (incoming: PastedEntities, selections: ImportSelections, category: PasteCategory, policy: PastePolicy) =>
    selections[category] && (incoming[category].length > 0 || policy === 'complete-candidate');

/** Mirrors Apply's replacement policy without changing either input; ordinary pastes retain empty categories. */
export function pastePreview(current: ConfigFormData, incoming: PastedEntities, selections: ImportSelections, policy: PastePolicy = 'selected-parts') {
    const existing = { ...current, drills: current.drills?.configs ?? [] };
    const replacing = (category: PasteCategory) => replacesCategory(incoming, selections, category, policy);
    const counts = categories.map(category => ({
        category,
        current: existing[category].length,
        incoming: incoming[category].length,
        result: replacing(category) ? incoming[category].length : existing[category].length,
        replacing: replacing(category),
    }));
    const result_ids = Object.fromEntries(categories.map(category => [category,
        new Set((replacing(category) ? incoming[category] : existing[category]).map(entity => entity.id)),
    ])) as Record<PasteCategory, Set<number>>;
    const crossings: PasteReferenceWarning[] = [];
    const inspect = (owner_type: 'inserter' | 'drill', owner_id: number, slot: PasteReferenceWarning['slot'], endpoint: { type: PasteReferenceWarning['endpoint_type']; id: number }) => {
        if (endpoint.id === 0) return;
        const owner_replaced = replacing(owner_type === 'inserter' ? 'inserters' : 'drills');
        const category = endpoint_category[endpoint.type];
        if (owner_replaced === replacing(category)) return;
        crossings.push({ owner_type, owner_id, slot, endpoint_type: endpoint.type, endpoint_id: endpoint.id,
            direction: owner_replaced ? 'incoming-to-retained' : 'retained-to-replaced',
            destination_exists: result_ids[category].has(endpoint.id) });
    };
    const inserters = replacing('inserters')
        ? incoming.inserters.map((inserter, index) => ({ ...inserter, id: inserter.id ?? index + 1 }))
        : existing.inserters;
    const drills = replacing('drills') ? incoming.drills : existing.drills;
    for (const drill of [...drills].sort((a, b) => a.id - b.id)) inspect('drill', drill.id, 'target', drill.target);
    for (const inserter of [...inserters].sort((a, b) => a.id - b.id)) {
        inspect('inserter', inserter.id, 'source', inserter.source);
        inspect('inserter', inserter.id, 'sink', inserter.sink);
    }
    const spatial_crossing = crossings.find(crossing => crossing.owner_type === 'inserter'
        && inserters.some(inserter => inserter.id === crossing.owner_id && inserter.sink.type === 'belt' && inserter.sink.drop !== undefined));
    const geometry_problem = spatial_crossing
        ? `${entityLabel('inserter', spatial_crossing.owner_id)} has an imported drop position tied to its route. Import its inserters and referenced entities together, or open a complete edited configuration file; this selection would reuse geometry with different entities.`
        : null;
    return { counts, crossings, geometry_problem };
}

/** What a pasted blueprint adds to a paste: the research its values were made with, and the step from one copy to the next */
interface BlueprintPaste {
    research: ResearchBlock;
    copy_offset: { x: number; y: number } | null;
}

/**
 * The research block a paste writes: its base names only the rows the paste writes, so a later profile leaves the rows the
 * user kept as they are. Null where the paste writes none of the rows research gives a value to.
 */
function researchOfPaste(block: ResearchBlock, incoming: PastedEntities, replacing: (category: PasteCategory) => boolean): ResearchBlock | null {
    const ids = (category: PasteCategory) => new Set(replacing(category) ? incoming[category].map(row => row.id) : []);
    const [machines, drills, inserters, belts, chests] = (['machines', 'drills', 'inserters', 'belts', 'chests'] as const).map(ids);
    if (machines.size + drills.size + inserters.size + belts.size + chests.size === 0) return null;
    return {
        ...block,
        base: {
            machines: block.base.machines.filter(row => machines.has(row.id)),
            drills: block.base.drills.filter(row => drills.has(row.id)),
            silos: block.base.silos.filter(row => chests.has(row.id)),
            inserters: block.base.inserters.filter(row => inserters.has(row.id)),
            belts: block.base.belts.filter(row => belts.has(row.id)),
        },
    };
}

/** The setpoint with the step from one copy to the next that the blueprint gives; with none, the step of an earlier build does not stay */
function withCopyOffset<Setpoint extends { copy_offset?: { x: number; y: number } }>(setpoint: Setpoint, offset: { x: number; y: number } | null): Setpoint {
    const kept = { ...setpoint };
    delete kept.copy_offset;
    return offset ? { ...kept, copy_offset: { ...offset } } : kept;
}

type OutputLinesSection = NonNullable<ConfigFormData['output_lines']>;

/** The item a saved graph carries: the ingredient of each config belt lane its terminal lanes name (several where they differ) */
function itemsOfSection(section: OutputLinesSection, belts: readonly { id: number; lanes: readonly { ingredient: ItemRef | null }[] }[]): ItemRef[] {
    if (!('terminal_lanes' in section)) return [];
    const items = section.terminal_lanes.map(lane => belts.find(belt => belt.id === lane.belt)?.lanes[lane.lane - 1]?.ingredient);
    return [...new ItemSet(items.filter(isItemRef))];
}

/**
 * The output lines after Apply:
 * - Apply replaces inserters or belts: both old sections go, and the incoming section is attached where Apply imports the
 *   rows it names (a graph: inserters and belts; fallbacks alone: inserters) and its item and copies are the resulting
 *   setpoint's; else a graph is refused, its drops written as fallbacks whose words are the refusal (`outputLinesAtSetpoint`).
 * - Apply keeps both: the old sections stay. A saved graph whose terminal lanes carry another item than the resulting
 *   setpoint item, or that holds other copies, is refused the same way (a target-only Apply); `{ fallbacks }` stays.
 */
function outputLinesAfterPaste(current: ConfigFormData, incoming: PastedEntities, replacing: (category: PasteCategory) => boolean,
    setpoint: { item: ItemRef | null; copies: number }, belts: readonly { id: number; lanes: readonly { ingredient: ItemRef | null }[] }[]): Pick<ConfigFormData, 'output_belt' | 'output_lines'> {
    const section = (lines: OutputLinesSection | null) => lines === null ? {} : { output_lines: lines };
    if (replacing('inserters') || replacing('belts')) {
        const incoming_lines = incoming.output_lines ?? null;
        if (incoming_lines === null || !replacing('inserters')) return {};
        if (!('drops' in incoming_lines)) return section(incoming_lines);
        if (!replacing('belts')) {
            return section(refusedOutputLines(incoming_lines, 'The pasted inserters need the belts from the same blueprint.', 'belts-kept'));
        }
        return section(outputLinesAtSetpoint(incoming_lines, incoming.output_lines_item ?? null, setpoint));
    }
    const kept = { ...(current.output_belt !== undefined && { output_belt: current.output_belt }) };
    const saved = current.output_lines;
    if (saved === undefined) return kept;
    // the section states no item: a saved graph carries the item of the belt lanes its ends name
    const items = itemsOfSection(saved, belts);
    const lines = items.length <= 1 ? outputLinesAtSetpoint(saved, items[0] ?? null, setpoint)
        : refusedOutputLines(saved, `The output lines carry ${items.map(item => itemLabel(item)).join(' and ')}. The output lines must carry the setpoint item.`, 'item-mismatch');
    return { ...kept, ...section(lines) };
}

/**
 * Apply the exact preview policy as one edit, leaving retained form rows and their UI identity untouched. A pasted
 * blueprint also writes its research block and the step between copies, and marks its machines as the blueprint's.
 */
export function applyPaste(current: ConfigFormData, incoming: PastedEntities, selections: ImportSelections,
    target?: TargetValues, blueprint?: BlueprintPaste, policy: PastePolicy = 'selected-parts'): ConfigFormData {
    const replacing = (category: PasteCategory) => replacesCategory(incoming, selections, category, policy);
    const withUuid = <T,>(row: T) => ({ ...row, _uuid: crypto.randomUUID() });
    const setpoint = selections.target && target ? target : current.setpoint;
    const research = blueprint ? researchOfPaste(blueprint.research, incoming, replacing) : null;
    // a block describes the rows a blueprint gave: rows from another source leave no block behind
    const rest = { ...current };
    const incoming_ground = incoming.ground_inserters;
    if (replacing('inserters') || (selections.inserters && incoming_ground?.length)) {
        delete rest._ground_inserters;
        if (incoming_ground?.length) rest._ground_inserters = incoming_ground.map(({ connected, ...ground }) => ({
            ...ground, ...(connected && replacing(connected.list) && { connected }),
        }));
    } else if (current._ground_inserters) {
        rest._ground_inserters = current._ground_inserters.map(({ connected, ...ground }) => ({
            ...ground, ...(connected && !replacing(connected.list) && { connected }),
        }));
    }
    if (!blueprint && categories.some(replacing)) delete rest.research;
    if (replacing('machines')) {
        delete rest.fluid_topology;
        if (incoming.fluid_topology !== undefined) rest.fluid_topology = incoming.fluid_topology;
    }
    // the output sections are written out explicitly: neither stays by the spread of the current form
    delete rest.output_belt;
    delete rest.output_lines;
    const belts = replacing('belts') ? incoming.belts : current.belts;
    const selected_inserters = replacing('inserters')
        ? incoming.inserters.map((row, index) => withUuid({ ...row, id: row.id ?? index + 1 }))
        : current.inserters;
    const stale_splitter_feeds = replacing('inserters') !== replacing('belts')
        && selected_inserters.some(row => 'splitter_feeds' in row.source && row.source.splitter_feeds !== undefined);
    const inserters = stale_splitter_feeds ? selected_inserters.map(row => {
        const source = remapSplitterFeeds(row.source, () => undefined);
        return source === row.source ? row : { ...row, source };
    }) : selected_inserters;
    const lines = outputLinesAfterPaste(current, incoming, replacing, setpoint, belts);
    const saved = lines.output_lines;
    const kept_old_lines = (blueprint === undefined || !replacing('inserters')) && current.output_lines !== undefined;
    const has_output_lines = saved !== undefined || kept_old_lines
        || ((replacing('inserters') || replacing('belts')) && incoming.output_lines !== undefined);
    const replaces_with_legacy_drops = blueprint === undefined && incoming.output_lines === undefined
        && replacing('inserters') && replacing('belts');
    let output_lines = saved;
    if (has_output_lines && !replaces_with_legacy_drops) {
        const drops = saved !== undefined && 'drops' in saved ? saved.drops : [];
        const named = new Set([...drops, ...(saved?.fallbacks ?? [])].map(row => `${row.inserter}/${row.copy}`));
        const refusal = saved?.fallbacks.find(row => row.cause === 'item-mismatch'
            || row.cause === 'copies-mismatch' || row.cause === 'belts-kept')
            ?? (replacing('belts') && !replacing('inserters')
                ? { cause: 'belts-replaced' as const, reason: 'The pasted belts need the inserters from the same blueprint.' }
                : { cause: 'unmapped-drop' as const, reason: '' });
        const missing = inserters.flatMap(row => {
            if (row.sink.type !== 'belt' || row.sink.drop_capture === undefined) return [];
            return Array.from({ length: Math.max(1, Math.ceil(setpoint.copies)) }, (_, index) => index + 1)
                .filter(copy => !named.has(`${row.id}/${copy}`))
                .map(copy => ({ inserter: row.id, copy, entity: null, rule: 'graph-refused' as const, cause: refusal.cause, reason: refusal.reason }));
        });
        if (missing.length > 0) output_lines = { ...saved, fallbacks: [...(saved?.fallbacks ?? []), ...missing] };
    }
    return sanitizePickupPathPositions({
        ...rest,
        ...lines,
        ...(output_lines !== undefined && { output_lines }),
        setpoint: blueprint ? withCopyOffset(setpoint, blueprint.copy_offset) : setpoint,
        ...(research !== null && { research }),
        machines: replacing('machines')
            ? incoming.machines.map(row => withUuid({ ...row, ...(blueprint && row.prototype !== undefined && { _prototype_source: 'blueprint' as const }) }))
            : current.machines,
        inserters,
        belts: replacing('belts') ? incoming.belts.map(withUuid) : current.belts,
        chests: replacing('chests') ? incoming.chests.map(withUuid) : current.chests,
        ...(replacing('drills') && { drills: { configs: incoming.drills.map(withUuid) } }),
    });
}
