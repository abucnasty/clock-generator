import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { entityLabel, type LabelKind } from 'clock-generator/light';
import { useBuildEditor } from '../editorPart';
import { RowEntityLink } from '../machines/MachineEntityLink';
import type { EditorEntity, RowRef } from '../model/entities';
import { Facts } from '../tables/cells';
import { beltConnectionsOf, type BeltEntity } from './beltState';

function LinkedList({ entries }: { entries: readonly { ref: RowRef; lane?: number }[] }) {
    return <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }}>
        {entries.map(({ ref, lane }) => (
            <Box key={`${ref.type}:${ref.id}`} component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
                <RowEntityLink target={ref} fallback={entityLabel(ref.type as LabelKind, ref.id)} />
                {lane !== undefined && <Typography component="span" variant="caption" color="textSecondary">lane {lane}</Typography>}
            </Box>
        ))}
    </Box>;
}

/** Connections tab for a selected belt: inserters, drills, and machines directly at it. */
export function BeltConnectionsTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'belt' ? <BeltConnectionsBody entity={entity} /> : null;
}

function BeltConnectionsBody({ entity }: { entity: BeltEntity }) {
    const { entities, facts } = useBuildEditor();
    const connections = useMemo(() => beltConnectionsOf(entity, entities, facts), [entity, entities, facts]);
    const has_any = connections.incoming_inserters.length > 0
        || connections.outgoing_inserters.length > 0
        || connections.incoming_drills.length > 0;

    return <Box sx={{ display: 'grid', gap: 1.5, pt: 1 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        {!has_any ? (
            <Typography variant="body2" color="textSecondary">
                No inserter or drill connects directly to this belt in the clock.
            </Typography>
        ) : (
            <Facts facts={[
                connections.incoming_inserters.length > 0 && ['Filled by', <LinkedList entries={connections.incoming_inserters} />],
                connections.incoming_drills.length > 0 && ['Drills dropping here', <LinkedList entries={connections.incoming_drills} />],
                connections.outgoing_inserters.length > 0 && ['Taken from by', <LinkedList entries={connections.outgoing_inserters} />],
            ]} />
        )}
        <Typography variant="caption" color="textSecondary">
            Connections follow from where entities stand in the layout.
        </Typography>
    </Box>;
}
