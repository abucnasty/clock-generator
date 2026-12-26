import { isItemRef, ItemMap, ItemSet, sameItem, type ItemRef, entityLabel } from "clock-generator/light";
import ArrowForward from '@mui/icons-material/ArrowForward';
import { Box, Button, Typography } from '@mui/material';
import type { OutputTransferSummary } from 'clock-generator/browser';
import type { RecipeLookup } from '../worker/types';
import { useGameNames } from '../hooks/useGameNames';
import { sourceItemsOf, takesFuelThroughChests } from '../utils/inferInserterItems';
import type { InserterFormData } from '@/utils/configForm/formData';
import type { ResultTargetBuild } from '../utils/resultTarget';
import { entityLabelIn } from '../utils/entityLabel';
import { GameName } from '@/controls/GameName';
import { ItemIcon } from '@/controls/FactorioIcon';

interface InputRoutesPanelProps {
    machine_id: number;
    build: ResultTargetBuild;
    getRecipeInfo?: RecipeLookup;
    /** Recipe ingredients plus fuel, when known. */
    inputs: readonly ItemRef[];
    /** The fuel among the inputs, when known */
    fuel?: ItemRef;
    /** While the machine's fuel is not known: whether it can be this item, which is then not called unassigned */
    mayBeFuel?: (item: ItemRef) => boolean;
    /** Null means route evidence has not been provided; an unavailable summary stays unavailable. */
    transfers: readonly OutputTransferSummary[] | null;
    loading?: boolean;
    onEditInserter?: (id: number) => void;
}

type Route = { item: ItemRef | null; label: string; detail: string; inserter_id?: number; inferred?: boolean };

export function InputRoutesPanel({ machine_id, build, getRecipeInfo, inputs, fuel, mayBeFuel, transfers, loading = false, onEditInserter }: InputRoutesPanelProps) {
    const { itemLabel } = useGameNames();
    const labelTarget = (target: { type: 'machine' | 'belt' | 'chest'; id: number }) => entityLabelIn(build.chests, target.type, target.id);
    const known_items = new ItemSet(inputs);
    const incoming_inserters = build.inserters.filter(row => row.sink.type === 'machine' && row.sink.id === machine_id);
    const missing_machine_source_summary = incoming_inserters.some(inserter => inserter.source.type === 'machine'
        && !(transfers ?? []).some(summary => summary.source.type === 'machine' && summary.source.id === inserter.source.id));
    const relevant_summaries = (transfers ?? []).filter(summary => summary.physical_target?.type === 'machine' && summary.physical_target.id === machine_id
        || incoming_inserters.some(inserter => inserter.source.type === 'machine' && summary.source.type === 'machine' && summary.source.id === inserter.source.id));
    let unavailable = transfers === null || missing_machine_source_summary || relevant_summaries.some(summary => summary.status === 'unavailable');
    const rows = new ItemMap<Route[]>();
    const unassigned: Route[] = [];
    const add = (route: Route) => {
        if (route.item === null || !known_items.has(route.item)) { unassigned.push(route); return; }
        const routes = rows.get(route.item) ?? [];
        routes.push(route);
        rows.set(route.item, routes);
    };

    // Direct machine delivery and drill drops are incoming only when the engine explicitly accepted them.
    for (const summary of transfers ?? []) {
        if (summary.physical_target?.type !== 'machine' || summary.physical_target.id !== machine_id) continue;
        if (summary.mechanism !== 'result-placement' && summary.mechanism !== 'mining-drop') continue;
        for (const result of summary.results) if (result.direct === 'accepted') {
            add({ item: result.item_name, label: summary.mechanism === 'mining-drop' ? 'Drill drop' : 'Direct machine output', detail: entityLabel(summary.source.type, summary.source.id) });
        }
    }

    // While the engine is asked for the routes, a connection whose route only it can name is not called unassigned.
    const routes_asked = transfers === null && loading;

    // Configured physical output/drop targets remain visible when their evidence DTO is absent, but are never treated
    // as accepted routes without an engine result saying so.
    for (const machine of build.machines) if (machine.result_target?.type === 'machine' && machine.result_target.id === machine_id
        && !(transfers ?? []).some(summary => summary.source.type === 'machine' && summary.source.id === machine.id)) {
        unavailable = true;
        if (!routes_asked) unassigned.push({ item: null, label: 'Configured direct output', detail: `${entityLabel('machine', machine.id)} → ${entityLabel('machine', machine_id)} · acceptance unavailable` });
    }
    for (const drill of build.drills) if (drill.target.type === 'machine' && drill.target.id === machine_id
        && !(transfers ?? []).some(summary => summary.source.type === 'drill' && summary.source.id === drill.id)) {
        unavailable = true;
        if (!routes_asked) unassigned.push({ item: null, label: 'Configured drill drop', detail: `${entityLabel('drill', drill.id)} → ${entityLabel('machine', machine_id)} · acceptance unavailable` });
    }

    // Engine route facts are authoritative for machine-output sources. Other configured sources are visibly inferred
    // from their source contents, inserter filters, and receiving-machine inputs.
    for (const inserter of incoming_inserters) {
        if (inserter.source.type === 'machine') {
            const summary = (transfers ?? []).find(candidate => candidate.source.type === 'machine' && candidate.source.id === inserter.source.id);
            if (summary) {
                let found = false;
                for (const result of summary.results) if (result.inserters.some(route => route.inserter_id === inserter.id && route.target.type === 'machine' && route.target.id === machine_id)) {
                    found = true;
                    add({ item: result.item_name, label: 'Configured machine inserter', detail: `${entityLabel('machine', inserter.source.id)} → ${entityLabel('machine', machine_id)}`, inserter_id: inserter.id });
                }
                if (!found) unassigned.push({ item: null, label: 'Configured machine inserter', detail: `${entityLabel('machine', inserter.source.id)} → ${entityLabel('machine', machine_id)} · ${summary.status === 'unavailable' ? 'other item routes unavailable' : 'no item route reported'}`, inserter_id: inserter.id });
                continue;
            }
            if (!routes_asked) unassigned.push({ item: null, label: 'Configured machine inserter', detail: `${entityLabel('machine', inserter.source.id)} → ${entityLabel('machine', machine_id)} · item route unavailable`, inserter_id: inserter.id });
            continue;
        }
        const itemsFrom = (source: InserterFormData['source']) => sourceItemsOf(source, build.machines, build.belts, build.chests, getRecipeInfo, build.inserters, build.drills);
        const source = itemsFrom(inserter.source);
        // While the fuel is not known, each item of the filter that can be it is traced as the fuel would be.
        for (const item of fuel ? [fuel] : (inserter.filters ?? []).filter(isItemRef).filter(entry => mayBeFuel?.(entry)))
            if (!source.some(entry => sameItem(entry, item)) && takesFuelThroughChests(inserter, item, itemsFrom, build.inserters)) source.push(item);
        if (source.length === 0) {
            unassigned.push({ item: null, label: 'Configured source connection', detail: `${labelTarget(inserter.source)} → ${entityLabel('machine', machine_id)} · source items unavailable or none inferred`, inserter_id: inserter.id });
            continue;
        }
        const items = source.filter(item => !inserter.filters?.length || (inserter.filter_mode === 'blacklist'
            ? !inserter.filters.some(entry => sameItem(entry, item)) : inserter.filters.some(entry => sameItem(entry, item))));
        if (items.length === 0) {
            unassigned.push({ item: null, label: 'Configured source connection', detail: `${labelTarget(inserter.source)} → ${entityLabel('machine', machine_id)} · all inferred items excluded by inserter filters`, inserter_id: inserter.id });
            continue;
        }
        for (const item of items) {
            if (known_items.has(item)) add({ item, label: 'From', detail: labelTarget(inserter.source), inserter_id: inserter.id });
            else if (!known_items.has(item)) unassigned.push({ item, label: 'Configured source connection', detail: `${labelTarget(inserter.source)} → ${entityLabel('machine', machine_id)} · item not in known inputs`, inserter_id: inserter.id, inferred: true });
        }
    }

    const shown_unassigned = unassigned.filter(route => route.item === null || !mayBeFuel?.(route.item));

    return <Box>
        <Typography variant="caption" color="textSecondary" component="div" sx={{ mb: 0.5 }}>Configured connections; timing and throughput are checked separately.</Typography>
        {loading && <Typography variant="body2" color="textSecondary">Checking input routes…</Typography>}
        {transfers === null && !loading && <Typography variant="body2" color="textSecondary">Input route details unavailable</Typography>}
        {relevant_summaries.some(summary => summary.status === 'unavailable') && <Typography variant="body2" color="textSecondary">Some input route details unavailable</Typography>}
        {inputs.length === 0 ? <Typography variant="body2" color="textSecondary">No known inputs</Typography> : inputs.map((item, index) => {
            const routes = rows.get(item) ?? [];
            return <Box key={index} role="group" aria-label={itemLabel(item)} sx={{ display: 'flex', gap: 1, py: 0.75, borderTop: 1, borderColor: 'divider' }}>
                <ItemIcon item={item} size={24} alt="" />
                <Box sx={{ minWidth: 0 }}><Typography variant="body2" sx={{ fontWeight: 600 }}><GameName id={item} with_quality_pip /></Typography>
                    {routes.length ? routes.map((route, index) => <Box key={`${route.label}-${route.inserter_id ?? index}`} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
                        <Typography variant="body2" color="textSecondary">{route.label}{route.label === 'From' ? ' ' : ': '}{route.detail}{route.inferred ? ' · configured' : ''}</Typography>
                        {route.inserter_id !== undefined && onEditInserter && <Button size="small" sx={{ minHeight: 26, p: 0 }} onClick={() => onEditInserter(route.inserter_id!)} aria-label={`Edit ${entityLabel('inserter', route.inserter_id)}`}><ArrowForward sx={{ fontSize: 14, mr: 0.25 }} />{entityLabel('inserter', route.inserter_id)}</Button>}
                    </Box>) : <Typography variant="body2" color="textSecondary">{unavailable ? 'Input routes unavailable' : 'No known incoming route'}</Typography>}
                </Box>
            </Box>;
        })}
        {shown_unassigned.length > 0 && <Box sx={{ mt: 1 }}><Typography variant="body2" sx={{ fontWeight: 600 }}>Unassigned configured connections</Typography>
            {shown_unassigned.map((route, index) => <Box key={`${route.inserter_id}-${index}`} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
                <Typography variant="body2" color="textSecondary">{route.item && <><GameName id={route.item} icon_size={16} /> · </>}{route.label}: {route.detail}</Typography>
                {route.inserter_id !== undefined && onEditInserter && <Button size="small" sx={{ minHeight: 26, p: 0 }} onClick={() => onEditInserter(route.inserter_id!)} aria-label={`Edit ${entityLabel('inserter', route.inserter_id)}`}><ArrowForward sx={{ fontSize: 14, mr: 0.25 }} />{entityLabel('inserter', route.inserter_id)}</Button>}
            </Box>)}</Box>}
    </Box>;
}
