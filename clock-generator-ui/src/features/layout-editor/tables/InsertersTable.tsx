import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { inferInserterItems } from '@/utils/inferInserterItems';
import { BLACKLIST_NOTE, filtersLabel, usesAutomaticFilters } from '@/utils/inserterFilters';
import { effectiveInserterStackSize, inserterTimingLabels } from '@/utils/inserterMetadata';
import { nearLaneItems } from '@/utils/nearLane';
import { FRONT_END_SUPPLY_LABELS, isFrontPickup, pickupTypeLabel, pickupTypeOf, unsupportedPickupOf } from '@/utils/pickupGeometry';
import { useBuildEditor } from '../editorPart';
import { listedOf, type EntityOf } from '../model/entities';
import { calculatedValueOf, resolvedFieldOf } from '../model/resolved';
import { EndOf, EntityTile, Facts, Items, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';
import { OverrideValue } from './OverrideValue';
import { useReadBuild } from './useReadBuild';
import { useRuleFacts } from './useRuleFacts';
import { enabledText, textOr } from './values';

type Inserter = EntityOf<'inserter'>;
type InserterRow = NonNullable<Inserter['row']>;

const LEFT_OUT = 'Left out of the clock';

const handText = (row: InserterRow) => {
    const size = effectiveInserterStackSize(row);
    return Number.isFinite(size) ? String(size) : 'unavailable';
};

/** Each hand moves these, by its filters or by what its two ends have in common */
function Moved({ row }: { row: InserterRow }) {
    const { machines, belts, chests, inserters, drills } = useReadBuild();
    const { getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const items = useMemo(() => usesAutomaticFilters(row.filters) ? inferInserterItems(row, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills) : row.filters!.filter(Boolean),
        [row, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills]);
    const label = filtersLabel(row, 'Automatic', 'Set');
    return <Box component="span" sx={{ display: 'inline-flex', verticalAlign: 'middle', alignItems: 'center', gap: 1 }}>
        {items.length > 0 && <Items items={items} />}<Box component="span" title={label === 'Blacklist' ? BLACKLIST_NOTE : undefined} sx={{ fontSize: 13, color: 'text.secondary' }}>{items.length === 0 ? 'No items inferred' : label}</Box>
    </Box>;
}

function InserterDetails({ entity }: { entity: Inserter }) {
    const { facts } = useBuildEditor();
    const { row } = entity;
    const { itemLabel } = useGameNames();
    const { belts } = useReadBuild();
    const ruleFacts = useRuleFacts('inserter');
    if (row === null) return <Typography variant="body2">{LEFT_OUT}.</Typography>;
    const { source, sink } = row;
    const labels = inserterTimingLabels(row, itemLabel);
    const lanes = nearLaneItems(source, belts);
    const near = lanes?.[(source.near_lane ?? 1) - 1];
    const resolved_hand = resolvedFieldOf(entity, facts, 'override_stack_size');
    const hand_shown = resolved_hand.value === null ? handText(row) : String(resolved_hand.value);
    const resolved_front = resolvedFieldOf(entity, facts, 'front_end_supply');
    const front_shown = resolved_front.is_stated ? (resolved_front.value ?? undefined) : (source.type === 'belt' ? source.front_end_supply : undefined);
    const resolved_enable = resolvedFieldOf(entity, facts, 'enable_control');
    const rule_row = resolved_enable.value ? { ...row, overrides: { ...row.overrides, enable_control: resolved_enable.value } } : { ...row, overrides: undefined };
    return <Facts facts={[
        ['Type', `${labels.type}, ${row.prototype === undefined ? 'automatic' : 'explicit'}`],
        ['Quality', `${labels.quality}, ${row.quality === undefined ? 'automatic' : 'explicit'}`],
        source.type === 'belt' && ['Picks up from', pickupTypeLabel(pickupTypeOf(source), unsupportedPickupOf(source))],
        source.type === 'belt' && isFrontPickup(source) && ['Front-end supply', front_shown ? FRONT_END_SUPPLY_LABELS[front_shown] : 'Not set'],
        lanes !== null && ['Nearest lane of the belt', source.near_lane === undefined ? 'Not set' : <>Lane {source.near_lane}: {near ? <ItemWith item={near} /> : 'empty'}</>],
        sink.drop !== undefined && ['Drops on', `${sink.drop.lane === undefined ? 'either lane' : `lane ${sink.drop.lane}`}, position ${sink.drop.position}`],
        ['Hand size', `${hand_shown}, ${resolved_hand.is_stated ? 'explicit' : 'automatic'}`],
        ...ruleFacts(rule_row),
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
        { key: 'items', header: 'Items', cell: ({ row }) => row === null ? '—' : <Moved row={row} /> },
        { key: 'to', header: 'To', cell: ({ row }) => row === null ? '—' : <EndOf end={row.sink} /> },
        { key: 'hand', header: 'Hand size', align: 'right', cell: inserter => {
            const resolved = resolvedFieldOf(inserter, facts, 'override_stack_size');
            const calc = calculatedValueOf(resolved);
            if (inserter.row === null && resolved.value === null) return '—';
            const shown = resolved.value === null ? (inserter.row ? handText(inserter.row) : '—') : String(resolved.value);
            return <OverrideValue entity={inserter} name="override_stack_size" label="Hand size" value={shown} calculated={textOr(calc ?? undefined, String)} />;
        } },
        { key: 'enabled', header: 'Enabled', cell: inserter => {
            if (inserter.row === null) return '—';
            const resolved_enable = resolvedFieldOf(inserter, facts, 'enable_control');
            const calc_enable = resolved_enable.calculated.kind === 'calculated'
                ? enabledText({ overrides: resolved_enable.calculated.value ? { enable_control: resolved_enable.calculated.value } : undefined })
                : null;
            return <OverrideValue entity={inserter} name="enable_control" label="Enabled" value={enabledText({ overrides: resolved_enable.value ? { enable_control: resolved_enable.value } : undefined })} calculated={calc_enable} />;
        } },
    ], [facts]);
    return <EntityTable label="Inserters" entities={inserters} lead={lead} columns={columns} details={InserterDetails} min_width={680} />;
}
