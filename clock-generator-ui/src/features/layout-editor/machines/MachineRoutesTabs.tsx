import { useMemo } from 'react';
import ArrowForward from '@mui/icons-material/ArrowForward';
import LocalFireDepartmentOutlined from '@mui/icons-material/LocalFireDepartmentOutlined';
import { Alert, Box, Typography } from '@mui/material';
import { entityLabel, infinityBeltVerdict, ItemMap, ItemSet, sameItem, type ItemRef } from 'clock-generator/light';
import { ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { isInfinityChest } from '@/utils/configForm/formData';
import { entityLabelIn } from '@/utils/entityLabel';
import { productKindOf } from '@/utils/fluids';
import { sourceItemsOf } from '@/utils/inferInserterItems';
import { craftingMachineOf, fuelsOf } from '@/utils/machinePrototype';
import { formatNumberText, formatRateText, TICK_DECIMALS } from '@/utils/numberText';
import { useBuildEditor } from '../editorPart';
import type { EntityOf, RowRef } from '../model/entities';
import { sectionIndexOf } from '../sections/sectionState';
import { Facts } from '../tables/cells';
import { useMachineFigures } from '../tables/useMachineFigures';
import { useReadBuild } from '../tables/useReadBuild';
import { RowEntityLink } from './MachineEntityLink';

type Machine = EntityOf<'machine'>;

interface IncomingRoute {
    item: ItemRef | null;
    kind: 'inserter' | 'direct' | 'drill';
    source: RowRef;
    source_label: string;
    inserter_id?: number;
    note?: string;
}

/** Shared status message when a machine has no calculated row (reading, outside section, no recipe, or left out). */
function NoRowMessage({ entity, direction }: { entity: Machine; direction: 'inputs' | 'outputs' }) {
    const { entities, facts } = useBuildEditor();
    const crafting_machines = useCraftingMachines();
    const section_info = useMemo(() => sectionIndexOf(entities, facts).infoOf(entity), [entities, facts, entity]);
    if (facts.read_state === 'reading') {
        return <Typography role="status" variant="body2" color="textSecondary">Updating…</Typography>;
    }
    if (section_info.left_out) {
        return <Typography variant="body2" color="textSecondary">
            Left out of the chosen section. Add it to the section to see its {direction} and rates.
        </Typography>;
    }
    const is_furnace = craftingMachineOf(crafting_machines, entity.prototype)?.type === 'furnace';
    if (is_furnace) {
        return <Typography variant="body2" color="textSecondary">
            Connect inserters with known items to see what this furnace {direction === 'inputs' ? 'takes' : 'makes'}.
        </Typography>;
    }
    if (entity.stated.recipe === undefined) {
        return <Typography variant="body2" color="textSecondary">
            Choose a recipe to see what this machine {direction === 'inputs' ? 'takes' : 'makes'}.
        </Typography>;
    }
    return <Typography variant="body2" color="textSecondary">
        Left out of the clock. No {direction} or rates are calculated for it.
    </Typography>;
}

/** Inputs tab: ingredients and fuel with per-machine rates, limits, and clickable links to every feeding entity. */
export function MachineInputsTab({ entity }: { entity: Machine }) {
    const { rate_view, facts: editor_facts } = useBuildEditor();
    const crafting_machines = useCraftingMachines();
    const build = useReadBuild();
    const { output_transfers, output_transfers_loading, getRecipeInfo } = useConfigurationState();
    const { itemLabel } = useGameNames();
    const one = useMemo(() => [entity], [entity]);
    const figures = useMachineFigures(one)(entity);

    const { row } = entity;
    if (row === null) return <NoRowMessage entity={entity} direction="inputs" />;

    const machine_facts = figures?.facts ?? null;
    const recipe = row.recipe === null ? null : getRecipeInfo(row.recipe);
    const known_machine = craftingMachineOf(crafting_machines, row.prototype);
    const mayBeFuel = (item: ItemRef) => machine_facts === null && row.fuel === undefined
        && (known_machine === undefined || fuelsOf(row, crafting_machines).includes(item.name));
    const input_items = [...new ItemSet([
        ...machine_facts?.inputs.map(({ item_name }) => item_name) ?? recipe?.ingredients ?? [],
        ...(machine_facts?.fuel ? [machine_facts.fuel.item_name] : []),
    ])];
    const known_items = new ItemSet(input_items);
    const labelTarget = (target: { type: 'machine' | 'belt' | 'chest'; id: number }) => entityLabelIn(build.chests, target.type, target.id);
    const incoming_inserters = build.inserters.filter(ins => ins.sink.type === 'machine' && ins.sink.id === row.id);
    const missing_machine_summary = incoming_inserters.some(ins => ins.source.type === 'machine'
        && !(output_transfers ?? []).some(summary => summary.source.type === 'machine' && summary.source.id === ins.source.id));
    const relevant_summaries = (output_transfers ?? []).filter(summary => summary.physical_target?.type === 'machine' && summary.physical_target.id === row.id
        || incoming_inserters.some(ins => ins.source.type === 'machine' && summary.source.type === 'machine' && summary.source.id === ins.source.id));
    let unavailable = output_transfers === null || missing_machine_summary || relevant_summaries.some(summary => summary.status === 'unavailable');

    const rows = new ItemMap<IncomingRoute[]>();
    const unassigned: IncomingRoute[] = [];
    const addRoute = (route: IncomingRoute) => {
        if (route.item === null || !known_items.has(route.item)) { unassigned.push(route); return; }
        const list = rows.get(route.item) ?? [];
        list.push(route);
        rows.set(route.item, list);
    };

    for (const summary of output_transfers ?? []) {
        if (summary.physical_target?.type !== 'machine' || summary.physical_target.id !== row.id) continue;
        if (summary.mechanism !== 'result-placement' && summary.mechanism !== 'mining-drop') continue;
        for (const result of summary.results) if (result.direct === 'accepted') {
            addRoute({
                item: result.item_name,
                kind: summary.mechanism === 'mining-drop' ? 'drill' : 'direct',
                source: summary.source,
                source_label: entityLabel(summary.source.type, summary.source.id),
            });
        }
    }

    const routes_asked = output_transfers === null && output_transfers_loading;
    for (const machine of build.machines) if (machine.result_target?.type === 'machine' && machine.result_target.id === row.id
        && !(output_transfers ?? []).some(summary => summary.source.type === 'machine' && summary.source.id === machine.id)) {
        unavailable = true;
        if (!routes_asked) unassigned.push({
            item: null, kind: 'direct', source: { type: 'machine', id: machine.id },
            source_label: entityLabel('machine', machine.id), note: 'Direct output acceptance unavailable',
        });
    }
    for (const drill of build.drills) if (drill.target.type === 'machine' && drill.target.id === row.id
        && !(output_transfers ?? []).some(summary => summary.source.type === 'drill' && summary.source.id === drill.id)) {
        unavailable = true;
        if (!routes_asked) unassigned.push({
            item: null, kind: 'drill', source: { type: 'drill', id: drill.id },
            source_label: entityLabel('drill', drill.id), note: 'Drill drop acceptance unavailable',
        });
    }

    for (const ins of incoming_inserters) {
        if (ins.source.type === 'machine') {
            const summary = (output_transfers ?? []).find(candidate => candidate.source.type === 'machine' && candidate.source.id === ins.source.id);
            if (summary) {
                let found = false;
                for (const result of summary.results) if (result.inserters.some(route => route.inserter_id === ins.id && route.target.type === 'machine' && route.target.id === row.id)) {
                    found = true;
                    addRoute({ item: result.item_name, kind: 'inserter', source: ins.source, source_label: labelTarget(ins.source), inserter_id: ins.id });
                }
                if (!found) unassigned.push({
                    item: null, kind: 'inserter', source: ins.source, source_label: labelTarget(ins.source), inserter_id: ins.id,
                    note: summary.status === 'unavailable' ? 'Other item routes unavailable' : 'No item route reported',
                });
                continue;
            }
            if (!routes_asked) unassigned.push({
                item: null, kind: 'inserter', source: ins.source, source_label: labelTarget(ins.source), inserter_id: ins.id,
                note: 'Item route unavailable',
            });
            continue;
        }
        const source = sourceItemsOf(ins.source, build.machines, build.belts, build.chests, getRecipeInfo, build.inserters, build.drills);
        if (source.length === 0) {
            unassigned.push({ item: null, kind: 'inserter', source: ins.source, source_label: labelTarget(ins.source), inserter_id: ins.id, note: 'Source items unavailable or none inferred' });
            continue;
        }
        const items = source.filter(item => !ins.filters?.length || (ins.filter_mode === 'blacklist'
            ? !ins.filters.some(entry => sameItem(entry, item)) : ins.filters.some(entry => sameItem(entry, item))));
        if (items.length === 0) {
            unassigned.push({ item: null, kind: 'inserter', source: ins.source, source_label: labelTarget(ins.source), inserter_id: ins.id, note: 'Excluded by inserter filters' });
            continue;
        }
        for (const item of items) {
            if (known_items.has(item)) addRoute({ item, kind: 'inserter', source: ins.source, source_label: labelTarget(ins.source), inserter_id: ins.id });
            else unassigned.push({ item, kind: 'inserter', source: ins.source, source_label: labelTarget(ins.source), inserter_id: ins.id, note: 'Not in known inputs' });
        }
    }

    const shown_unassigned = unassigned.filter(route => route.item === null || !mayBeFuel(route.item));
    const share = figures?.load ?? 1;
    const target_unavailable = rate_view === 'target' && figures?.at_target === undefined;

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 0.75 }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>
                {rate_view === 'target' ? 'Required at target' : 'Maximum inputs'}
            </Typography>
            <Typography variant="caption" color="textSecondary">Per machine · per copy</Typography>
        </Box>

        {editor_facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        {output_transfers_loading && <Typography variant="caption" color="textSecondary">Checking input routes…</Typography>}
        {target_unavailable && <Typography variant="caption" color="textSecondary">Rates at the setpoint unavailable; showing maximum rates.</Typography>}

        {input_items.length === 0 ? <Typography variant="body2" color="textSecondary">No known inputs.</Typography> : input_items.map(item => {
            const routes = rows.get(item) ?? [];
            const is_fuel = machine_facts?.fuel !== undefined && sameItem(machine_facts.fuel.item_name, item)
                && !machine_facts.inputs.some(input => sameItem(input.item_name, item));
            const input_fact = machine_facts?.inputs.find(input => sameItem(input.item_name, item));
            const fuel_fact = is_fuel ? machine_facts?.fuel : undefined;
            const kind = productKindOf(item);
            const rate_value = input_fact ? input_fact.consumption_rate_per_second * share
                : fuel_fact ? fuel_fact.consumption_rate_per_second * share : undefined;
            return <Box key={`${item.name}:${item.quality}`} component="section" aria-label={itemLabel(item)}
                sx={{ display: 'grid', gap: 0.75, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <ItemIcon item={item} size={24} alt="" />
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                            {is_fuel && <LocalFireDepartmentOutlined aria-hidden sx={{ fontSize: 15, color: 'text.secondary' }} />}
                            <GameName id={item} with_quality_pip />
                            {is_fuel && <Typography component="span" variant="caption" color="textSecondary">(fuel)</Typography>}
                        </Typography>
                        {input_fact && <Typography variant="caption" color="textSecondary">
                            {formatNumberText(input_fact.amount_per_craft)}/craft · limit {input_fact.automated_insertion_limit}
                        </Typography>}
                        {fuel_fact && <Typography variant="caption" color="textSecondary">
                            {formatNumberText(fuel_fact.amount_per_craft, { max_decimals: TICK_DECIMALS })}/craft
                        </Typography>}
                    </Box>
                    {rate_value !== undefined && <Typography variant="body2" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                        {formatRateText(rate_value, { product_kind: kind })}
                    </Typography>}
                </Box>
                {routes.length > 0 ? <Box sx={{ display: 'grid', gap: 0.5 }}>
                    {routes.map((route, index) => <Box key={`${route.kind}-${route.source.type}-${route.source.id}-${route.inserter_id ?? index}`}
                        sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
                        <RowEntityLink target={route.source} fallback={route.source_label} />
                        {route.inserter_id !== undefined ? <>
                            <ArrowForward aria-hidden sx={{ fontSize: 15, color: 'text.secondary' }} />
                            <RowEntityLink target={{ type: 'inserter', id: route.inserter_id }} fallback={entityLabel('inserter', route.inserter_id)} />
                        </> : <Typography variant="caption" color="textSecondary">
                            {route.kind === 'drill' ? 'Drill drop' : 'Direct output'}
                        </Typography>}
                    </Box>)}
                </Box> : <Typography variant="body2" color="textSecondary">
                    {kind === 'fluid' ? 'By pipe' : unavailable ? 'Input routes unavailable' : 'No known incoming route'}
                </Typography>}
            </Box>;
        })}

        {shown_unassigned.length > 0 && <Box component="section" aria-label="Other connections" sx={{ display: 'grid', gap: 0.75, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
            <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700 }}>Other connections</Typography>
            {shown_unassigned.map((route, index) => <Box key={`${route.kind}-${route.source.id}-${route.inserter_id ?? index}`} sx={{ display: 'grid', gap: 0.25 }}>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
                    <RowEntityLink target={route.source} fallback={route.source_label} />
                    {route.inserter_id !== undefined && <>
                        <ArrowForward aria-hidden sx={{ fontSize: 15, color: 'text.secondary' }} />
                        <RowEntityLink target={{ type: 'inserter', id: route.inserter_id }} fallback={entityLabel('inserter', route.inserter_id)} />
                    </>}
                </Box>
                <Typography variant="caption" color="textSecondary">
                    {route.item && <><GameName id={route.item} /> · </>}{route.note}
                </Typography>
            </Box>)}
        </Box>}
    </Box>;
}

/** Outputs tab: products with per-machine rates, clickable destination/inserter/direct links, and machine timing facts. */
export function MachineOutputsTab({ entity }: { entity: Machine }) {
    const { rate_view, facts: editor_facts } = useBuildEditor();
    const build = useReadBuild();
    const { output_transfers, output_generation_issues, output_transfers_loading, getRecipeInfo } = useConfigurationState();
    const { itemLabel } = useGameNames();
    const one = useMemo(() => [entity], [entity]);
    const figures = useMachineFigures(one)(entity);

    const { row } = entity;
    if (row === null) return <NoRowMessage entity={entity} direction="outputs" />;

    const machine_facts = figures?.facts ?? null;
    const recipe = row.recipe === null ? null : getRecipeInfo(row.recipe);
    const summary = output_transfers?.find(candidate => candidate.source.type === 'machine' && candidate.source.id === row.id) ?? null;
    const generation_issues = output_generation_issues.filter(issue => issue.machine_id === row.id);
    const output_facts = machine_facts?.outputs ?? (machine_facts ? [{
        item_name: machine_facts.output_item,
        amount_per_craft: machine_facts.output_per_craft,
        rate_per_second: machine_facts.output_rate_per_second,
        rate_ratio: machine_facts.output_rate_ratio ?? { numerator: machine_facts.output_rate_per_second, denominator: 1 },
        output_block_size: machine_facts.output_block_size,
        product_kind: machine_facts.product_kind,
        stochastic: false,
    }] : []);
    const labelTarget = (target: { type: 'machine' | 'belt' | 'chest'; id: number }) => entityLabelIn(build.chests, target.type, target.id);
    const direct_target = summary?.physical_target ?? row.result_target ?? null;
    const target_chest = direct_target?.type === 'chest' ? build.chests.find(chest => chest.id === direct_target.id) : undefined;
    const can_enable_removal = target_chest !== undefined && isInfinityChest(target_chest) && !target_chest.remove_unfiltered_items
        && infinityBeltVerdict({ inserters: build.inserters, belts: build.belts }, target_chest) === null;
    const load = figures?.load ?? null;
    const target_unavailable = rate_view === 'target' && figures?.at_target === undefined;
    const items = summary ? summary.results.map(result => result.item_name) : (output_facts.length > 0 ? output_facts.map(out => out.item_name) : (recipe?.results ?? []));

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 0.75 }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>
                {rate_view === 'target' ? 'Produced at target' : 'Maximum outputs'}
            </Typography>
            <Typography variant="caption" color="textSecondary">Per machine · per copy</Typography>
        </Box>

        {load !== null && <Typography variant="body2" sx={{ color: load > 1 ? 'warning.main' : 'text.secondary', fontWeight: load > 1 ? 700 : 400 }}>
            Capacity used: {formatNumberText(load * 100, { max_decimals: 1 })}%{load > 1 ? ' — above max' : ''}
        </Typography>}

        {editor_facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        {output_transfers_loading && <Typography variant="caption" color="textSecondary">Checking output routes…</Typography>}
        {target_unavailable && <Typography variant="caption" color="textSecondary">Rates at the setpoint unavailable; showing maximum rates.</Typography>}
        {generation_issues.map(issue => <Alert key={`${issue.machine_id}:${issue.target_machine_id}:${issue.code}`} severity="warning">{issue.message}</Alert>)}

        {summary?.mechanism === 'result-placement' && summary.results.length > 0 && summary.results.every(result => result.direct === 'rejected') && direct_target !== null && (
            <Box sx={{ display: 'grid', gap: 0.5 }}>
                <Typography variant="body2" color="textSecondary">
                    This target currently takes none of these results. Change the target or its settings, or remove the results with inserters.
                </Typography>
                {can_enable_removal && <Typography variant="body2" color="textSecondary">
                    On {labelTarget(direct_target)}, enable &ldquo;Also remove unfiltered items&rdquo; to accept these results directly.
                </Typography>}
            </Box>
        )}

        {items.length === 0 ? <Typography variant="body2" color="textSecondary">No known outputs.</Typography> : items.map(item => {
            const result = summary?.results.find(candidate => sameItem(candidate.item_name, item));
            const fact = output_facts.find(candidate => sameItem(candidate.item_name, item));
            const planned_rate = rate_view === 'target'
                ? figures?.at_target?.outputs?.find(candidate => sameItem(candidate.item_name, item))?.rate_per_second
                : undefined;
            const rate_value = planned_rate ?? fact?.rate_per_second;
            const kind = fact?.product_kind ?? productKindOf(item);
            return <Box key={`${item.name}:${item.quality}`} component="section" aria-label={itemLabel(item)}
                sx={{ display: 'grid', gap: 0.75, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <ItemIcon item={item} size={24} alt="" />
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}><GameName id={item} with_quality_pip /></Typography>
                        {fact && <Typography variant="caption" color="textSecondary">
                            {fact.stochastic ? 'Expected ' : ''}{formatNumberText(fact.amount_per_craft)}/craft
                            {fact.output_block_size !== null ? ` · output block ${fact.output_block_size}` : ''}
                        </Typography>}
                    </Box>
                    {rate_value !== undefined && <Typography variant="body2" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                        {formatRateText(rate_value, { product_kind: kind })}
                    </Typography>}
                </Box>

                {result === undefined ? <Typography variant="body2" color="textSecondary">
                    {kind === 'fluid' ? 'By pipe' : output_transfers_loading ? 'Checking output routes…' : 'Output routes unavailable'}
                </Typography> : <Box sx={{ display: 'grid', gap: 0.5 }}>
                    {result.direct === 'accepted' && direct_target !== null && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
                        <Typography variant="body2" color="textSecondary">Direct to</Typography>
                        <RowEntityLink target={direct_target} fallback={labelTarget(direct_target)} />
                    </Box>}
                    {result.direct === 'rejected' && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
                        <Typography variant="body2" color="textSecondary">Stays in machine output</Typography>
                        {direct_target !== null && <RowEntityLink target={direct_target} fallback={labelTarget(direct_target)} />}
                    </Box>}
                    {result.inserters.map(ins => <Box key={ins.inserter_id} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
                        <RowEntityLink target={{ type: 'inserter', id: ins.inserter_id }} fallback={entityLabel('inserter', ins.inserter_id)} />
                        <ArrowForward aria-hidden sx={{ fontSize: 15, color: 'text.secondary' }} />
                        <RowEntityLink target={ins.target} fallback={labelTarget(ins.target)} />
                    </Box>)}
                    {kind === 'fluid' && result.inserters.length === 0 && result.direct !== 'accepted' && (
                        <Typography variant="body2" color="textSecondary">By pipe</Typography>
                    )}
                    {result.coverage === 'missing' && <Typography variant="body2" sx={{ color: 'warning.main' }}>No route for this item</Typography>}
                    {result.coverage === 'unknown' && result.inserters.length === 0 && (
                        <Typography variant="body2" color="textSecondary">Output routes unavailable</Typography>
                    )}
                </Box>}
            </Box>;
        })}

        {machine_facts !== null && <Box component="section" aria-label="Timing" sx={{ display: 'grid', gap: 0.75, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
            <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700 }}>Timing</Typography>
            <Facts facts={[
                ['Craft', `${formatNumberText(machine_facts.ticks_per_craft, { max_decimals: TICK_DECIMALS })} ticks`],
                ['Bonus', `${formatNumberText(machine_facts.ticks_per_bonus_craft, { max_decimals: TICK_DECIMALS })} ticks`],
                ['Insertion duration', `${formatNumberText(machine_facts.insertion_duration_ticks, { max_decimals: TICK_DECIMALS })} ticks`],
                ['Insertion limit multiplier', formatNumberText(machine_facts.overload_multiplier, { max_decimals: TICK_DECIMALS })],
            ]} />
        </Box>}
    </Box>;
}
