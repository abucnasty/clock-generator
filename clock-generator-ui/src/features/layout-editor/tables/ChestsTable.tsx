import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { ContainerChestSummary } from '@/components/fields/ContainerChestFields';
import { useGameNames } from '@/hooks/useGameNames';
import { CHEST_TYPE_LABELS } from '@/utils/configForm/formData';
import { useBuildEditor } from '../editorPart';
import { inserterCountsOf, listedOf, type EntityOf } from '../model/entities';
import { shownChestOf, type ShownChest } from '../model/entityShown';
import { overridesOf } from '../model/overrides';
import { calculatedValueOf } from '../model/resolved';
import { useEntityWords } from '../useEntityWords';
import { EntityTile, Facts, Items, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';
import { OverrideValue } from './OverrideValue';
import { percentText, textOr, timesText } from './values';

type Chest = EntityOf<'chest'>;

function ChestItems({ shown }: { shown: ShownChest }) {
    if (shown.requested_items.length > 0) return <><Items items={shown.requested_items} /> <Quiet>requested</Quiet></>;
    return shown.named_items.length > 0 ? <Items items={shown.named_items} /> : <Quiet>Any item</Quiet>;
}

/** What it is set to, but for the values that a user can override */
function ChestSettings({ shown }: { shown: ShownChest }) {
    if (shown.is_infinity) {
        return <>{shown.infinity.remove_unfiltered_items ? 'Also removes unfiltered items' : 'Keeps unfiltered items'}</>;
    }
    if (shown.buffer_storage_size !== null) return <>Storage size {shown.buffer_storage_size}</>;
    if (shown.container_summary === null) return null;
    return <ContainerChestSummary chest={shown.container_summary} />;
}

/** The slots or the stock of a chest, one by one */
function ChestDetails({ entity }: { entity: Chest }) {
    const { build, edit_data, facts } = useBuildEditor();
    const { itemLabel } = useGameNames();
    const shown = shownChestOf(entity, build, facts, undefined, edit_data);
    const note = shown.in_clock
        ? null
        : shown.outside_section
            ? 'Left out of the clock. Outside the chosen section.'
            : 'No inserter reaches this chest.';
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {note !== null && <Typography variant="body2">{note}</Typography>}
        {shown.chest_type !== null && <Facts facts={[
            ['Type', CHEST_TYPE_LABELS[shown.chest_type]],
            shown.buffer_storage_size !== null && ['Storage size', shown.buffer_storage_size],
            shown.buffer_storage_size !== null && ['Item filter', shown.buffer_item_filter ? <ItemWith key="filter" item={shown.buffer_item_filter}>{itemLabel(shown.buffer_item_filter)}</ItemWith> : 'None'],
        ]} />}
        {shown.details_lists.map(({ name, lines }) => <Box key={name} component="section" aria-label={name}>
            <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700 }}>{name}</Typography>
            {lines.length === 0 ? <Typography variant="body2" color="textSecondary">None</Typography>
                : <Box component="ul" sx={{ m: 0, pl: 2.5, fontSize: 14, columns: '200px' }}>{lines.map(({ item, text }, at) => <li key={at}>{item === null ? '' : `${itemLabel(item)}, `}{text}</li>)}</Box>}
        </Box>)}
    </Box>;
}

function ChestLead({ chest }: { chest: Chest }) {
    const { titleOf } = useEntityWords();
    return <><EntityTile entity={chest} /><span>{titleOf(chest)}</span></>;
}

const lead = { header: 'Chest', cell: (chest: Chest) => <ChestLead chest={chest} /> };

export function ChestsTable() {
    const { build, edit_data, entities, facts } = useBuildEditor();
    const { iconLabel } = useGameNames();
    const chests = useMemo(() => listedOf(entities, ['chest']) as Chest[], [entities]);
    const countOf = useMemo(() => inserterCountsOf(entities), [entities]);
    const shown_map = useMemo(
        () => new Map(chests.map(chest => [chest.entity_number, shownChestOf(chest, build, facts, undefined, edit_data)])),
        [chests, build, facts, edit_data],
    );
    const columns = useMemo((): EntityColumn<Chest>[] => [
        { key: 'type', header: 'Type', cell: ({ prototype }) => iconLabel(prototype) },
        { key: 'items', header: 'Items', cell: chest => <ChestItems shown={shown_map.get(chest.entity_number)!} /> },
        { key: 'settings', header: 'Settings', cell: chest => {
            const shown = shown_map.get(chest.entity_number)!;
            if (shown.stale_type) return '—';
            const settings = shown.row !== null || shown.is_infinity ? <ChestSettings shown={shown} /> : null;
            const silo_overrides = shown.is_rocket_silo
                ? overridesOf(chest).map(({ name, label }) => {
                    if (name === 'crafting_speed' && shown.speed_value !== null) {
                        return <Box key={name} component="span" sx={{ display: 'block' }}>
                            <OverrideValue entity={chest} name={name} label={label} value={timesText(shown.speed_value)} calculated={textOr(calculatedValueOf(shown.crafting_speed) ?? undefined, timesText)} />
                        </Box>;
                    }
                    if (name === 'productivity' && shown.productivity_value !== null) {
                        return <Box key={name} component="span" sx={{ display: 'block' }}>
                            <OverrideValue entity={chest} name={name} label={label} value={percentText(shown.productivity_value)} calculated={textOr(calculatedValueOf(shown.productivity) ?? undefined, percentText)} />
                        </Box>;
                    }
                    return null;
                }).filter(Boolean)
                : [];
            if (!shown.in_clock && settings === null && silo_overrides.length === 0) return '—';
            return <>
                {!shown.in_clock && <Box component="span" sx={{ display: 'block' }}><Quiet>Left out of the clock</Quiet></Box>}
                {settings}
                {silo_overrides}
            </>;
        } },
        { key: 'inserters', header: 'Inserters', title: 'How many take from it or drop into it', align: 'right', cell: chest => countOf(chest) },
    ], [iconLabel, countOf, shown_map]);
    return <EntityTable label="Chests" entities={chests} lead={lead} columns={columns} details={ChestDetails} min_width={560} />;
}
