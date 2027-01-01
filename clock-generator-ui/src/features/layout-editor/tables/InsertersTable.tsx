import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { BLACKLIST_NOTE } from '@/utils/inserterFilters';
import { inserterTimingLabels } from '@/utils/inserterMetadata';
import { FRONT_END_SUPPLY_LABELS, isFrontPickup, pickupTypeLabel, pickupTypeOf, unsupportedPickupOf } from '@/utils/pickupGeometry';
import { useBuildEditor } from '../editorPart';
import { listedOf, rowsOf, type EntityOf } from '../model/entities';
import { shownInserterOf, type ShownInserter } from '../model/entityShown';
import { calculatedValueOf } from '../model/resolved';
import { EndOf, EntityTile, Facts, Items, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';
import { OverrideValue } from './OverrideValue';
import { useReadBuild } from './useReadBuild';
import { useRuleFacts } from './useRuleFacts';
import { textOr } from './values';

type Inserter = EntityOf<'inserter'>;

const LEFT_OUT = 'Left out of the clock';

const handText = (hand: number | null) => hand === null ? 'unavailable' : String(hand);

/** Each hand moves these, by its filters or by what its two ends have in common; works even when left out of the clock */
function Moved({ shown }: { shown: ShownInserter }) {
    const { moves } = shown;
    const text = moves.items.length > 0 ? moves.label : moves.empty_label;
    return <Box component="span" sx={{ display: 'inline-flex', verticalAlign: 'middle', alignItems: 'center', gap: 1 }}>
        {moves.items.length > 0 && <Items items={moves.items} />}
        <Box component="span" title={moves.origin === 'blacklist' ? BLACKLIST_NOTE : undefined} sx={{ fontSize: 13, color: 'text.secondary' }}>{text}</Box>
    </Box>;
}

function InserterDetails({ entity }: { entity: Inserter }) {
    const { entities, facts } = useBuildEditor();
    const active_rows = useReadBuild();
    const { getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const { itemLabel } = useGameNames();
    const ruleFacts = useRuleFacts('inserter');
    const shown = shownInserterOf(entity, entities, facts, getRecipeInfo, crafting_machines, active_rows);
    const labels = inserterTimingLabels(shown.row ?? { prototype: entity.prototype, quality: entity.quality ?? 'normal' }, itemLabel);
    const hand_origin = shown.hand_is_set ? 'set' : 'automatic';
    if (shown.source === null || shown.sink === null) {
        return <Box sx={{ display: 'grid', gap: 1 }}>
            <Typography variant="body2">{LEFT_OUT}.</Typography>
            <Facts facts={[
                ['Type', labels.type],
                ['Quality', labels.quality],
                shown.supply_field.is_stated && shown.supply_field.value !== null && ['Front-end supply', `${FRONT_END_SUPPLY_LABELS[shown.supply_field.value]}, set`],
                (shown.hand !== null || shown.hand_field.is_stated) && ['Hand size', `${handText(shown.hand)}, ${hand_origin}`],
                shown.enable_field.is_stated && shown.enabled_text !== null && ['Enabled', `${shown.enabled_text}, set`],
            ]} />
        </Box>;
    }
    const { source, sink } = shown;
    const near = shown.near_lane_items?.[(source.near_lane ?? 1) - 1];
    return <Box sx={{ display: 'grid', gap: 1 }}>
        {!shown.in_clock && <Typography variant="body2">{LEFT_OUT}.</Typography>}
        <Facts facts={[
            ['Type', labels.type],
            ['Quality', labels.quality],
            source.type === 'belt' && ['Picks up from', pickupTypeLabel(pickupTypeOf(source), unsupportedPickupOf(source))],
            source.type === 'belt' && isFrontPickup(source) && ['Front-end supply', shown.supply_field.value ? `${FRONT_END_SUPPLY_LABELS[shown.supply_field.value]}, ${shown.supply_field.is_stated ? 'set' : 'automatic'}` : 'Not set'],
            shown.near_lane_items !== null && ['Nearest lane of the belt', source.near_lane === undefined ? 'Not set' : <>Lane {source.near_lane}: {near ? <ItemWith item={near} /> : 'empty'}</>],
            sink.drop !== undefined && ['Drops on', `${sink.drop.lane === undefined ? 'either lane' : `lane ${sink.drop.lane}`}, position ${sink.drop.position}`],
            ['Hand size', `${handText(shown.hand)}, ${hand_origin}`],
            ...(shown.clocked_id !== null
                ? ruleFacts(shown.clocked_id, shown.enable_control)
                : shown.enable_field.is_stated && shown.enabled_text !== null ? [['Enabled', `${shown.enabled_text}, set`] as const] : []),
        ]} />
    </Box>;
}

/** What the lead of an inserter says under its number while the last check refused it */
function InserterLead({ inserter, clocked_id }: { inserter: Inserter; clocked_id: number | null }) {
    const { itemLabel } = useGameNames();
    const { refused_inserter_ids } = useConfigurationState();
    const labels = inserterTimingLabels({ prototype: inserter.prototype, quality: inserter.quality ?? 'normal' }, itemLabel);
    return <><EntityTile entity={inserter} /><span>{labels.type}
        {clocked_id !== null && refused_inserter_ids.has(clocked_id) && <Box component="span" sx={{ display: 'block', fontSize: 13, color: 'error.main' }}>Refused by the last check</Box>}
    </span></>;
}

export function InsertersTable() {
    const { entities, facts } = useBuildEditor();
    const { getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const inserters = useMemo(() => listedOf(entities, ['inserter']) as Inserter[], [entities]);
    const active_rows = useMemo(() => rowsOf(entities), [entities]);
    const shown_map = useMemo(
        () => new Map(inserters.map(inserter => [inserter.entity_number, shownInserterOf(inserter, entities, facts, getRecipeInfo, crafting_machines, active_rows)])),
        [inserters, entities, facts, getRecipeInfo, crafting_machines, active_rows],
    );
    const lead = useMemo(() => ({
        header: 'Inserter',
        cell: (inserter: Inserter) => <InserterLead inserter={inserter} clocked_id={shown_map.get(inserter.entity_number)?.clocked_id ?? null} />,
    }), [shown_map]);
    const columns = useMemo((): EntityColumn<Inserter>[] => [
        { key: 'from', header: 'From', cell: inserter => {
            const shown = shown_map.get(inserter.entity_number)!;
            return !shown.in_clock || shown.source === null ? <Quiet>{LEFT_OUT}</Quiet> : <EndOf end={shown.source} />;
        } },
        { key: 'items', header: 'Items', cell: inserter => <Moved shown={shown_map.get(inserter.entity_number)!} /> },
        { key: 'to', header: 'To', cell: inserter => {
            const shown = shown_map.get(inserter.entity_number)!;
            return !shown.in_clock || shown.sink === null ? '—' : <EndOf end={shown.sink} />;
        } },
        { key: 'hand', header: 'Hand size', align: 'right', cell: inserter => {
            const shown = shown_map.get(inserter.entity_number)!;
            if (shown.stale_type) return '—';
            if (shown.hand === null && !shown.in_clock && !shown.hand_field.is_stated) return '—';
            const calc = calculatedValueOf(shown.hand_field);
            return <OverrideValue entity={inserter} name="override_stack_size" label="Hand size" value={handText(shown.hand)} calculated={textOr(calc ?? undefined, String)} />;
        } },
        { key: 'enabled', header: 'Enabled', cell: inserter => {
            const shown = shown_map.get(inserter.entity_number)!;
            if (shown.stale_type || shown.enabled_text === null) return '—';
            return <OverrideValue entity={inserter} name="enable_control" label="Enabled" value={shown.enabled_text} calculated={shown.calculated_enabled_text} />;
        } },
    ], [shown_map]);
    return <EntityTable label="Inserters" entities={inserters} lead={lead} columns={columns} details={InserterDetails} min_width={680} />;
}
