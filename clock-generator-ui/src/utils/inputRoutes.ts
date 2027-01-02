import { entityLabel, ItemMap, ItemSet, sameItem, type ItemRef } from 'clock-generator/light';
import type { OutputTransferSummary } from 'clock-generator/browser';
import type { RecipeLookup } from '../worker/types';
import { entityLabelIn } from './entityLabel';
import { sourceItemsOf } from './inferInserterItems';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from './configForm/formData';

/** The parts of the build that input routes inspect to infer source items. */
export interface ResultTargetBuild {
    machines: MachineFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    inserters: InserterFormData[];
    drills: readonly DrillFormData[];
}

export interface CollectedInputRoute {
    item: ItemRef | null;
    kind: 'inserter' | 'direct' | 'drill';
    source: { type: 'machine' | 'belt' | 'chest' | 'drill'; id: number };
    source_label: string;
    label: string;
    detail: string;
    note?: string;
    inserter_id?: number;
    inferred?: boolean;
}

export interface CollectedInputRoutes {
    rows: ItemMap<CollectedInputRoute[]>;
    unassigned: CollectedInputRoute[];
    unavailable: boolean;
    has_unavailable_summary: boolean;
}

export interface CollectInputRoutesArgs {
    machine_id: number;
    build: ResultTargetBuild;
    getRecipeInfo?: RecipeLookup;
    /** Recipe ingredients plus fuel, when known. */
    inputs: readonly ItemRef[];
    /** While the machine's fuel is not known: whether it can be this item, which is then not called unassigned */
    mayBeFuel?: (item: ItemRef) => boolean;
    /** Null means route evidence has not been provided; an unavailable summary stays unavailable. */
    transfers: readonly OutputTransferSummary[] | null;
    loading?: boolean;
}

/** Collects accepted engine input routes and inferred non-machine source routes for one machine. */
export function collectInputRoutes({ machine_id, build, getRecipeInfo, inputs, mayBeFuel, transfers, loading = false }: CollectInputRoutesArgs): CollectedInputRoutes {
    const labelTarget = (target: { type: 'machine' | 'belt' | 'chest'; id: number }) => entityLabelIn(build.chests, target.type, target.id);
    const known_items = new ItemSet(inputs);
    const incoming_inserters = build.inserters.filter(row => row.sink.type === 'machine' && row.sink.id === machine_id);
    const missing_machine_source_summary = incoming_inserters.some(inserter => inserter.source.type === 'machine'
        && !(transfers ?? []).some(summary => summary.source.type === 'machine' && summary.source.id === inserter.source.id));
    const relevant_summaries = (transfers ?? []).filter(summary => summary.physical_target?.type === 'machine' && summary.physical_target.id === machine_id
        || incoming_inserters.some(inserter => inserter.source.type === 'machine' && summary.source.type === 'machine' && summary.source.id === inserter.source.id));
    const has_unavailable_summary = relevant_summaries.some(summary => summary.status === 'unavailable');
    let unavailable = transfers === null || missing_machine_source_summary || has_unavailable_summary;
    const rows = new ItemMap<CollectedInputRoute[]>();
    const unassigned: CollectedInputRoute[] = [];
    const add = (route: CollectedInputRoute) => {
        if (route.item === null || !known_items.has(route.item)) { unassigned.push(route); return; }
        const routes = rows.get(route.item) ?? [];
        routes.push(route);
        rows.set(route.item, routes);
    };

    // Direct machine delivery and drill drops are incoming only when the engine explicitly accepted them.
    for (const summary of transfers ?? []) {
        if (summary.physical_target?.type !== 'machine' || summary.physical_target.id !== machine_id) continue;
        if (summary.mechanism !== 'result-placement' && summary.mechanism !== 'mining-drop') continue;
        const source_label = entityLabel(summary.source.type, summary.source.id);
        for (const result of summary.results) if (result.direct === 'accepted') {
            add({
                item: result.item_name,
                kind: summary.mechanism === 'mining-drop' ? 'drill' : 'direct',
                source: summary.source,
                source_label,
                label: summary.mechanism === 'mining-drop' ? 'Drill drop' : 'Direct machine output',
                detail: source_label,
            });
        }
    }

    // While the engine is asked for the routes, a connection whose route only it can name is not called unassigned.
    const routes_asked = transfers === null && loading;

    // Configured physical output/drop targets remain visible when their evidence DTO is absent, but are never treated
    // as accepted routes without an engine result saying so.
    for (const machine of build.machines) if (machine.result_target?.type === 'machine' && machine.result_target.id === machine_id
        && !(transfers ?? []).some(summary => summary.source.type === 'machine' && summary.source.id === machine.id)) {
        unavailable = true;
        const source_label = entityLabel('machine', machine.id);
        if (!routes_asked) unassigned.push({
            item: null, kind: 'direct', source: { type: 'machine', id: machine.id }, source_label,
            label: 'Configured direct output', detail: `${source_label} → ${entityLabel('machine', machine_id)} · acceptance unavailable`,
            note: 'Direct output acceptance unavailable',
        });
    }
    for (const drill of build.drills) if (drill.target.type === 'machine' && drill.target.id === machine_id
        && !(transfers ?? []).some(summary => summary.source.type === 'drill' && summary.source.id === drill.id)) {
        unavailable = true;
        const source_label = entityLabel('drill', drill.id);
        if (!routes_asked) unassigned.push({
            item: null, kind: 'drill', source: { type: 'drill', id: drill.id }, source_label,
            label: 'Configured drill drop', detail: `${source_label} → ${entityLabel('machine', machine_id)} · acceptance unavailable`,
            note: 'Drill drop acceptance unavailable',
        });
    }

    // Engine route facts are authoritative for machine-output sources. Other configured sources are visibly inferred
    // from their source contents, inserter filters, and receiving-machine inputs.
    for (const inserter of incoming_inserters) {
        const source_label = labelTarget(inserter.source);
        if (inserter.source.type === 'machine') {
            const summary = (transfers ?? []).find(candidate => candidate.source.type === 'machine' && candidate.source.id === inserter.source.id);
            if (summary) {
                let found = false;
                for (const result of summary.results) if (result.inserters.some(route => route.inserter_id === inserter.id && route.target.type === 'machine' && route.target.id === machine_id)) {
                    found = true;
                    add({
                        item: result.item_name, kind: 'inserter', source: inserter.source, source_label,
                        label: 'Configured machine inserter', detail: `${source_label} → ${entityLabel('machine', machine_id)}`,
                        inserter_id: inserter.id,
                    });
                }
                if (!found) unassigned.push({
                    item: null, kind: 'inserter', source: inserter.source, source_label,
                    label: 'Configured machine inserter',
                    detail: `${source_label} → ${entityLabel('machine', machine_id)} · ${summary.status === 'unavailable' ? 'other item routes unavailable' : 'no item route reported'}`,
                    note: summary.status === 'unavailable' ? 'Other item routes unavailable' : 'No item route reported',
                    inserter_id: inserter.id,
                });
                continue;
            }
            if (!routes_asked) unassigned.push({
                item: null, kind: 'inserter', source: inserter.source, source_label,
                label: 'Configured machine inserter', detail: `${source_label} → ${entityLabel('machine', machine_id)} · item route unavailable`,
                note: 'Item route unavailable', inserter_id: inserter.id,
            });
            continue;
        }
        const source = sourceItemsOf(inserter.source, build.machines, build.belts, build.chests, getRecipeInfo, build.inserters, build.drills);
        if (source.length === 0) {
            unassigned.push({
                item: null, kind: 'inserter', source: inserter.source, source_label,
                label: 'Configured source connection', detail: `${source_label} → ${entityLabel('machine', machine_id)} · source items unavailable or none inferred`,
                note: 'Source items unavailable or none inferred', inserter_id: inserter.id,
            });
            continue;
        }
        const items = source.filter(item => !inserter.filters?.length || (inserter.filter_mode === 'blacklist'
            ? !inserter.filters.some(entry => sameItem(entry, item)) : inserter.filters.some(entry => sameItem(entry, item))));
        if (items.length === 0) {
            unassigned.push({
                item: null, kind: 'inserter', source: inserter.source, source_label,
                label: 'Configured source connection', detail: `${source_label} → ${entityLabel('machine', machine_id)} · all inferred items excluded by inserter filters`,
                note: 'Excluded by inserter filters', inserter_id: inserter.id,
            });
            continue;
        }
        for (const item of items) {
            if (known_items.has(item)) add({ item, kind: 'inserter', source: inserter.source, source_label, label: 'From', detail: source_label, inserter_id: inserter.id });
            else unassigned.push({
                item, kind: 'inserter', source: inserter.source, source_label,
                label: 'Configured source connection', detail: `${source_label} → ${entityLabel('machine', machine_id)} · item not in known inputs`,
                note: 'Not in known inputs', inserter_id: inserter.id, inferred: true,
            });
        }
    }

    const shown_unassigned = unassigned.filter(route => route.item === null || !mayBeFuel?.(route.item));
    return { rows, unassigned: shown_unassigned, unavailable, has_unavailable_summary };
}
