import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { inferInserterItems } from '@/utils/inferInserterItems';
import { BLACKLIST_NOTE } from '@/utils/inserterFilters';
import { inserterTimingLabels } from '@/utils/inserterMetadata';
import { nearLaneItems } from '@/utils/nearLane';
import { FRONT_END_SUPPLY_LABELS, isFrontPickup, pickupTypeLabel, pickupTypeOf, unsupportedPickupOf } from '@/utils/pickupGeometry';
import { useBuildEditor } from '../editorPart';
import { hasHandOverride } from '../inserters/inserterState';
import { listedOf, type EntityOf } from '../model/entities';
import { calculatedValueOf, hasStaleReadType, inserterFiltersOriginOf, readHandOf, resolvedFieldOf } from '../model/resolved';
import { EndOf, EntityTile, Facts, Items, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';
import { OverrideValue } from './OverrideValue';
import { useReadBuild } from './useReadBuild';
import { useRuleFacts } from './useRuleFacts';
import { enabledText, textOr } from './values';

type Inserter = EntityOf<'inserter'>;
type InserterRow = NonNullable<Inserter['row']>;

const LEFT_OUT = 'Left out of the clock';

const handText = (hand: number | null) => hand === null ? 'unavailable' : String(hand);

/** Each hand moves these, by its filters or by what its two ends have in common; works even when left out of the clock */
function Moved({ entity, row }: { entity: Inserter; row: InserterRow | null }) {
    const { machines, belts, chests, inserters, drills } = useReadBuild();
    const { getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const inferred = useMemo(
        () => row === null ? [] : inferInserterItems(row, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills),
        [row, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills],
    );
    const moves = inserterFiltersOriginOf(entity, row, inferred);
    const text = moves.items.length > 0 ? moves.label : moves.empty_label;
    return <Box component="span" sx={{ display: 'inline-flex', verticalAlign: 'middle', alignItems: 'center', gap: 1 }}>
        {moves.items.length > 0 && <Items items={moves.items} />}
        <Box component="span" title={moves.origin === 'blacklist' ? BLACKLIST_NOTE : undefined} sx={{ fontSize: 13, color: 'text.secondary' }}>{text}</Box>
    </Box>;
}

function InserterDetails({ entity }: { entity: Inserter }) {
    const { facts } = useBuildEditor();
    const { row } = entity;
    const { itemLabel } = useGameNames();
    const { belts } = useReadBuild();
    const ruleFacts = useRuleFacts('inserter');
    const supply = resolvedFieldOf(entity, facts, 'front_end_supply');
    const hand_res = resolvedFieldOf(entity, facts, 'override_stack_size');
    const enable_res = resolvedFieldOf(entity, facts, 'enable_control');
    const hand = readHandOf(entity, facts) ?? hand_res.value;
    if (row === null) {
        const labels = inserterTimingLabels({ prototype: entity.prototype, quality: entity.quality ?? 'normal' }, itemLabel);
        return <Box sx={{ display: 'grid', gap: 1 }}>
            <Typography variant="body2">{LEFT_OUT}.</Typography>
            <Facts facts={[
                ['Type', labels.type],
                ['Quality', labels.quality],
                supply.is_stated && supply.value !== null && ['Front-end supply', `${FRONT_END_SUPPLY_LABELS[supply.value]}, set`],
                (hand !== null || hand_res.is_stated) && ['Hand size', `${handText(hand)}, ${hasHandOverride(entity) ? 'set' : 'automatic'}`],
                enable_res.is_stated && ['Enabled', `${enabledText({ overrides: enable_res.value ? { enable_control: enable_res.value } : undefined })}, set`],
            ]} />
        </Box>;
    }
    const { source, sink } = row;
    const labels = inserterTimingLabels(row, itemLabel);
    const lanes = nearLaneItems(source, belts);
    const near = lanes?.[(source.near_lane ?? 1) - 1];
    return <Facts facts={[
        ['Type', labels.type],
        ['Quality', labels.quality],
        source.type === 'belt' && ['Picks up from', pickupTypeLabel(pickupTypeOf(source), unsupportedPickupOf(source))],
        source.type === 'belt' && isFrontPickup(source) && ['Front-end supply', supply.value ? `${FRONT_END_SUPPLY_LABELS[supply.value]}, ${supply.is_stated ? 'set' : 'automatic'}` : 'Not set'],
        lanes !== null && ['Nearest lane of the belt', source.near_lane === undefined ? 'Not set' : <>Lane {source.near_lane}: {near ? <ItemWith item={near} /> : 'empty'}</>],
        sink.drop !== undefined && ['Drops on', `${sink.drop.lane === undefined ? 'either lane' : `lane ${sink.drop.lane}`}, position ${sink.drop.position}`],
        ['Hand size', `${handText(hand)}, ${hasHandOverride(entity) ? 'set' : 'automatic'}`],
        ...ruleFacts(row),
    ]} />;
}

/** What the lead of an inserter says under its number while the last check refused it */
function InserterLead({ inserter }: { inserter: Inserter }) {
    const { itemLabel } = useGameNames();
    const { refused_inserter_ids } = useConfigurationState();
    const labels = inserterTimingLabels({ prototype: inserter.prototype, quality: inserter.quality ?? 'normal' }, itemLabel);
    return <><EntityTile entity={inserter} /><span>{labels.type}
        {inserter.row !== null && refused_inserter_ids.has(inserter.row.id) && <Box component="span" sx={{ display: 'block', fontSize: 13, color: 'error.main' }}>Refused by the last check</Box>}
    </span></>;
}

const lead = { header: 'Inserter', cell: (inserter: Inserter) => <InserterLead inserter={inserter} /> };

export function InsertersTable() {
    const { entities, facts } = useBuildEditor();
    const inserters = useMemo(() => listedOf(entities, ['inserter']) as Inserter[], [entities]);
    const columns = useMemo((): EntityColumn<Inserter>[] => [
        { key: 'from', header: 'From', cell: ({ row }) => row === null ? <Quiet>{LEFT_OUT}</Quiet> : <EndOf end={row.source} /> },
        { key: 'items', header: 'Items', cell: inserter => <Moved entity={inserter} row={inserter.row} /> },
        { key: 'to', header: 'To', cell: ({ row }) => row === null ? '—' : <EndOf end={row.sink} /> },
        { key: 'hand', header: 'Hand size', align: 'right', cell: inserter => {
            if (inserter.row === null && hasStaleReadType(inserter, facts)) return '—';
            const resolved = resolvedFieldOf(inserter, facts, 'override_stack_size');
            const hand = readHandOf(inserter, facts) ?? resolved.value;
            if (hand === null && inserter.row === null && !resolved.is_stated) return '—';
            const calc = calculatedValueOf(resolved);
            return <OverrideValue entity={inserter} name="override_stack_size" label="Hand size" value={handText(hand)} calculated={textOr(calc ?? undefined, String)} />;
        } },
        { key: 'enabled', header: 'Enabled', cell: inserter => {
            if (inserter.row === null && hasStaleReadType(inserter, facts)) return '—';
            const resolved_enable = resolvedFieldOf(inserter, facts, 'enable_control');
            if (inserter.row === null && !resolved_enable.is_stated) return '—';
            const calc_enable = resolved_enable.calculated.kind === 'calculated'
                ? enabledText({ overrides: resolved_enable.calculated.value ? { enable_control: resolved_enable.calculated.value } : undefined })
                : null;
            const value = inserter.row !== null
                ? enabledText(inserter.row)
                : enabledText({ overrides: resolved_enable.value ? { enable_control: resolved_enable.value } : undefined });
            return <OverrideValue entity={inserter} name="enable_control" label="Enabled" value={value} calculated={calc_enable} />;
        } },
    ], [facts]);
    return <EntityTable label="Inserters" entities={inserters} lead={lead} columns={columns} details={InserterDetails} min_width={680} />;
}
