import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { entityLabel } from 'clock-generator/light';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { inferInserterItems } from '@/utils/inferInserterItems';
import { BLACKLIST_NOTE } from '@/utils/inserterFilters';
import { nearLaneItems } from '@/utils/nearLane';
import { pickupTypeLabel, pickupTypeOf, unsupportedPickupOf } from '@/utils/pickupGeometry';
import { countOf } from '@/utils/undoSnapshot';
import { useBuildEditor } from '../editorPart';
import { rowsOf, type EditorEntity } from '../model/entities';
import { inserterFiltersOriginOf } from '../model/resolved';
import { Facts, Items, ItemWith } from '../tables/cells';
import { RowEntityLink } from '../machines/MachineEntityLink';
import { InserterFrontEndSupplyField } from './InserterFields';
import { inserterRowOf, type InserterEntity } from './inserterState';

const isInserter = (entity: EditorEntity): entity is InserterEntity => entity.kind === 'inserter';

function SingleInserterConnections({ entity }: { entity: InserterEntity }) {
    const { entities, facts } = useBuildEditor();
    const single = useMemo(() => [entity], [entity]);
    const { getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const row = inserterRowOf(entity, facts);
    const read_rows = useMemo(
        () => row === null ? null : (entity.row !== null ? rowsOf(entities) : facts.whole_rows),
        [row, entity.row, entities, facts.whole_rows],
    );
    const inferred = useMemo(() => {
        if (row === null || read_rows === null) return [];
        return inferInserterItems(row, read_rows.machines, read_rows.belts, read_rows.chests, getRecipeInfo, read_rows.inserters, crafting_machines, read_rows.drills);
    }, [row, read_rows, getRecipeInfo, crafting_machines]);

    const moves = inserterFiltersOriginOf(entity, row, inferred);
    const moves_value = moves.items.length > 0
        ? <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75 }}>
            <Items items={moves.items} />
            <Typography component="span" variant="caption" color="textSecondary" title={moves.origin === 'blacklist' ? BLACKLIST_NOTE : undefined}>
                {moves.label}
            </Typography>
        </Box>
        : <Typography component="span" variant="caption" color="textSecondary" title={moves.origin === 'blacklist' ? BLACKLIST_NOTE : undefined}>
            {moves.empty_label}
        </Typography>;

    const ground = facts.ground_inserters.get(entity.entity_number);
    if (row === null) {
        return <Box sx={{ display: 'grid', gap: 1.5 }}>
            {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
            <Facts facts={[
                ground !== undefined && (ground.end === 'pickup' || ground.end === 'both'
                    ? ['Takes from', 'Ground']
                    : ground.connected !== undefined && ['Takes from', <RowEntityLink target={ground.connected} fallback={entityLabel(ground.connected.type, ground.connected.id)} />]),
                ground !== undefined && (ground.end === 'drop' || ground.end === 'both'
                    ? ['Drops into', 'Ground']
                    : ground.connected !== undefined && ['Drops into', <RowEntityLink target={ground.connected} fallback={entityLabel(ground.connected.type, ground.connected.id)} />]),
                ['Moves', moves_value],
            ]} />
            <Typography variant="body2" color="textSecondary">
                Left out of the clock. What an inserter takes from and drops into follows from where it stands in the layout.
            </Typography>
            <InserterFrontEndSupplyField entities={single} />
        </Box>;
    }

    const { source, sink } = row;
    const lanes = read_rows === null ? null : nearLaneItems(source, read_rows.belts);
    const near_item = lanes?.[(source.near_lane ?? 1) - 1];

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        <Facts facts={[
            ['Takes from', <RowEntityLink target={source} fallback={entityLabel(source.type, source.id)} />],
            source.type === 'belt' && ['Picks up from', pickupTypeLabel(pickupTypeOf(source), unsupportedPickupOf(source))],
            lanes !== null && ['Nearest lane', source.near_lane === undefined
                ? 'Not set'
                : <>Lane {source.near_lane}: {near_item ? <ItemWith item={near_item} /> : 'empty'}</>],
            ['Drops into', <RowEntityLink target={sink} fallback={entityLabel(sink.type, sink.id)} />],
            sink.drop !== undefined && ['Drops on', `${sink.drop.lane === undefined ? 'either lane' : `lane ${sink.drop.lane}`}, position ${sink.drop.position}`],
            ['Moves', moves_value],
        ]} />
        <InserterFrontEndSupplyField entities={single} />
        <Typography variant="caption" color="textSecondary">
            What an inserter takes from and drops into follows from where it stands in the layout.
        </Typography>
    </Box>;
}

/** Connections tab for one selected inserter: read-only layout ends with links, plus front-end supply where it fits. */
export function InserterConnectionsTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'inserter' ? <SingleInserterConnections entity={entity} /> : null;
}

/** Connections tab for many selected inserters: front-end supply for applicable inserters and a selection summary. */
export function MultiInserterConnectionsTab({ entities }: { entities: readonly EditorEntity[] }) {
    const inserters = useMemo(() => entities.filter(isInserter), [entities]);
    const { facts } = useBuildEditor();
    if (inserters.length === 0) return null;
    const active_count = inserters.filter(entity => entity.row !== null).length;
    const left_out_count = inserters.length - active_count;
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        <InserterFrontEndSupplyField entities={inserters} />
        <Typography variant="body2" color="textSecondary">
            {countOf(inserters.length, 'inserter', 'inserters')} selected
            {left_out_count > 0 ? ` (${active_count} active, ${left_out_count} left out of the clock)` : ''}.
            {' '}Select one inserter to inspect and jump to what it takes from and drops into.
        </Typography>
    </Box>;
}
