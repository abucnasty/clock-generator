import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { ContainerChestSummary } from '@/components/fields/ContainerChestFields';
import { useGameNames } from '@/hooks/useGameNames';
import { CHEST_TYPE_LABELS, isBufferChest, isContainerChest, isInfinityChest, isRocketSilo } from '@/utils/configForm/formData';
import { useBuildEditor } from '../editorPart';
import { inserterCountsOf, listedOf, type EntityOf } from '../model/entities';
import { overridesOf } from '../model/overrides';
import { calculatedValueOf, hasStaleReadType, resolvedFieldOf } from '../model/resolved';
import { useEntityWords } from '../useEntityWords';
import { EntityTile, Facts, Items, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';
import { OverrideValue } from './OverrideValue';
import { percentText, textOr, timesText } from './values';

type Chest = EntityOf<'chest'>;
type ChestRow = NonNullable<Chest['row']>;

/** The items that the settings of a chest name */
function namedItems(row: ChestRow) {
    const items = isBufferChest(row) ? [row.item_filter] : isInfinityChest(row) ? row.item_filter.map(({ item_name }) => item_name)
        : [...isRocketSilo(row) ? [] : (row.slot_filters ?? []).map(filter => 'item' in filter ? filter.item : null), ...(row.contents ?? []).map(({ item }) => item)];
    return items.filter(item => item !== null && item !== undefined);
}

function ChestItems({ chest }: { chest: Chest }) {
    const asked = chest.stated.requests ?? [];
    const items = chest.row === null ? [] : namedItems(chest.row);
    if (asked.length > 0) return <><Items items={asked} /> <Quiet>requested</Quiet></>;
    return items.length > 0 ? <Items items={items} /> : <Quiet>Any item</Quiet>;
}

/** What it is set to, but for the values that a user can override */
function ChestSettings({ row }: { row: ChestRow }) {
    if (isBufferChest(row)) return <>Storage size {row.storage_size}</>;
    if (isInfinityChest(row)) return <>{row.remove_unfiltered_items ? 'Also removes unfiltered items' : 'Keeps unfiltered items'}</>;
    return <ContainerChestSummary chest={row} />;
}

/** The slots or the stock of a chest, one by one */
function ChestDetails({ entity: { row } }: { entity: Chest }) {
    const { itemLabel } = useGameNames();
    if (row === null) return <Typography variant="body2">No inserter reaches this chest.</Typography>;
    const listed: { name: string; lines: { item: Parameters<typeof itemLabel>[0] | null; text: string }[] }[] = isInfinityChest(row)
        ? [{ name: 'Filters', lines: row.item_filter.map(({ item_name, request_count }) => ({ item: item_name, text: `stock ${request_count}` })) }]
        : !isContainerChest(row) ? []
            : isRocketSilo(row) ? [{ name: 'Starts with', lines: (row.contents ?? []).map(({ item, count }) => ({ item, text: `${count}` })) }]
                : [{ name: 'Slot filters', lines: (row.slot_filters ?? []).map(filter => ({ item: 'item' in filter ? filter.item ?? null : null, text: `slot ${filter.slot}${filter.blocked ? ', blocked' : ''}` })) },
                    { name: 'Starts with', lines: (row.contents ?? []).map(({ item, count, slot }) => ({ item, text: `${count} in slot ${slot}` })) }];
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        <Facts facts={[['Type', CHEST_TYPE_LABELS[row.type]], isBufferChest(row) && ['Storage size', row.storage_size], isBufferChest(row) && ['Item filter', row.item_filter ? <ItemWith key="filter" item={row.item_filter}>{itemLabel(row.item_filter)}</ItemWith> : 'None']]} />
        {listed.map(({ name, lines }) => <Box key={name} component="section" aria-label={name}>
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
    const { entities, facts } = useBuildEditor();
    const { iconLabel } = useGameNames();
    const chests = useMemo(() => listedOf(entities, ['chest']) as Chest[], [entities]);
    const countOf = useMemo(() => inserterCountsOf(entities), [entities]);
    const columns = useMemo((): EntityColumn<Chest>[] => [
        { key: 'type', header: 'Type', cell: ({ prototype }) => iconLabel(prototype) },
        { key: 'items', header: 'Items', cell: chest => <ChestItems chest={chest} /> },
        { key: 'settings', header: 'Settings', cell: chest => {
            const { row } = chest;
            const resolved_speed = resolvedFieldOf(chest, facts, 'crafting_speed');
            const resolved_prod = resolvedFieldOf(chest, facts, 'productivity');
            if (row === null) {
                if (hasStaleReadType(chest, facts)) return '—';
                const stated_overrides = [
                    resolved_speed.is_stated && resolved_speed.value !== null && <Box key="crafting_speed" component="span" sx={{ display: 'block' }}>
                        <OverrideValue entity={chest} name="crafting_speed" label="Crafting speed" value={timesText(resolved_speed.value)} calculated={textOr(calculatedValueOf(resolved_speed) ?? undefined, timesText)} />
                    </Box>,
                    resolved_prod.is_stated && resolved_prod.value !== null && <Box key="productivity" component="span" sx={{ display: 'block' }}>
                        <OverrideValue entity={chest} name="productivity" label="Productivity" value={percentText(resolved_prod.value)} calculated={textOr(calculatedValueOf(resolved_prod) ?? undefined, percentText)} />
                    </Box>,
                ].filter(Boolean);
                return stated_overrides.length > 0 ? <><Quiet>Left out of the clock</Quiet>{stated_overrides}</> : '—';
            }
            return <>
                <ChestSettings row={row} />
                {isRocketSilo(row) && overridesOf(chest).map(({ name, label }) => <Box key={name} component="span" sx={{ display: 'block' }}>
                    {name === 'crafting_speed' ? <OverrideValue entity={chest} name={name} label={label} value={timesText(row.crafting_speed ?? 1)} calculated={textOr(calculatedValueOf(resolved_speed) ?? undefined, timesText)} />
                        : <OverrideValue entity={chest} name={name} label={label} value={percentText(row.productivity ?? 0)} calculated={textOr(calculatedValueOf(resolved_prod) ?? undefined, percentText)} />}
                </Box>)}
            </>;
        } },
        { key: 'inserters', header: 'Inserters', title: 'How many take from it or fill it', align: 'right', cell: chest => countOf(chest) },
    ], [countOf, facts, iconLabel]);
    return <EntityTable label="Chests" entities={chests} lead={lead} columns={columns} details={ChestDetails} min_width={620} />;
}
