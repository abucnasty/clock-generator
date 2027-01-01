import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { entityLabel } from 'clock-generator/light';
import { CHEST_TYPE_LABELS, isBufferChest, isInfinityChest, isRocketSilo } from '@/utils/configForm/formData';
import { useBuildEditor } from '../editorPart';
import { RowEntityLink } from '../machines/MachineEntityLink';
import type { EditorEntity } from '../model/entities';
import { resolvedFieldOf, settledValueOf } from '../model/resolved';
import { Facts, Items } from '../tables/cells';
import { chestConnectionsOf, chestRowOf, type ChestEntity } from './containerState';

function LinkList({ refs, empty }: { refs: readonly { type: string; id: number }[]; empty: string }) {
    if (refs.length === 0) return <Typography component="span" variant="body2" color="textSecondary">{empty}</Typography>;
    return <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
        {refs.map(ref => <RowEntityLink key={`${ref.type}:${ref.id}`} target={ref} fallback={entityLabel(ref.type as 'inserter' | 'drill' | 'machine', ref.id)} />)}
    </Box>;
}

/** Connections tab for chests, vehicles, and rocket silos: incoming feeders, outgoing takers, and modelled role. */
export function ContainerConnectionsTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'chest' ? <ChestConnectionsBody entity={entity} /> : null;
}

function ChestConnectionsBody({ entity }: { entity: ChestEntity }) {
    const { entities, facts } = useBuildEditor();
    const row = chestRowOf(entity, facts);
    const whole_rows = facts.whole_rows;
    const connections = useMemo(() => chestConnectionsOf(entity, entities, { whole_rows }), [entity, entities, whole_rows]);

    if (row === null) {
        return <Box sx={{ display: 'grid', gap: 1.5 }}>
            {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
            <Typography variant="body2" color="textSecondary">
                Left out of the clock. Connections follow from the inserters, mining drills, and recyclers placed around it.
            </Typography>
        </Box>;
    }

    const incoming = [...connections.incoming_inserters, ...connections.incoming_drills, ...connections.incoming_machines];
    const items = isBufferChest(row)
        ? (row.item_filter ? [row.item_filter] : [])
        : isInfinityChest(row)
            ? row.item_filter.flatMap(filter => filter.item_name ? [filter.item_name] : [])
            : [];

    const live_remove_cargo = isRocketSilo(row)
        ? settledValueOf(resolvedFieldOf(entity, facts, 'remove_cargo'), Boolean(row.remove_cargo)) === true
        : false;

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        <Facts facts={[
            ['Modelled as', CHEST_TYPE_LABELS[row.type]],
            isBufferChest(row) && ['Holds', items.length > 0 ? <Items items={items} /> : 'None'],
            isInfinityChest(row) && ['Filters', items.length > 0 ? <Items items={items} /> : row.remove_unfiltered_items ? 'Removes all items' : 'None'],
            isRocketSilo(row) && ['Rocket cargo', live_remove_cargo ? 'Removed continuously' : 'Kept in silo'],
            ['Filled by', <LinkList refs={incoming} empty="Nothing" />],
            ['Taken from by', <LinkList refs={connections.outgoing_inserters} empty="Nothing" />],
        ]} />
        <Typography variant="caption" color="textSecondary">
            Connections follow from the inserters, mining drills, and recyclers placed around this entity.
        </Typography>
    </Box>;
}
