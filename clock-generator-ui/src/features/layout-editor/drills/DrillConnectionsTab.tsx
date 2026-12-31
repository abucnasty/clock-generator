import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { entityLabel } from 'clock-generator/light';
import { OutputTransferPanel } from '@/components/OutputTransferPanel';
import { useConfigurationState } from '@/features/configuration';
import { useBuildEditor } from '../editorPart';
import { RowEntityLink } from '../machines/MachineEntityLink';
import { isRow, piecesOf, rowsOf, type EditorEntity } from '../model/entities';
import { selectShowAndFocusSettings } from '../questions/selectAndShow';
import { Facts, ItemWith } from '../tables/cells';
import { drillRowOf, type DrillEntity } from './drillState';

/** Connections tab for a mining drill: read-only drop target link, mined resource, and output routes. */
export function DrillConnectionsTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'drill' ? <DrillConnectionsBody entity={entity} /> : null;
}

function DrillConnectionsBody({ entity }: { entity: DrillEntity }) {
    const editor = useBuildEditor();
    const { entities, facts } = editor;
    const { output_transfers, output_transfers_loading } = useConfigurationState();
    const row = drillRowOf(entity, facts);

    const read_rows = useMemo(
        () => row === null ? null : (entity.row !== null ? rowsOf(entities) : facts.whole_rows),
        [row, entity.row, entities, facts.whole_rows],
    );

    if (row === null) {
        return <Box sx={{ display: 'grid', gap: 1.5 }}>
            {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
            <Typography variant="body2" color="textSecondary">
                Left out of the clock. What a mining drill drops into follows from where it stands and faces in the layout.
            </Typography>
        </Box>;
    }

    const summary = output_transfers?.find(entry => entry.source.type === 'drill' && entry.source.id === row.id) ?? null;
    const target_fallback = entityLabel(row.target.type, row.target.id);
    const selectInserter = (id: number) => {
        const found = entities.find(candidate => isRow(candidate, { type: 'inserter', id }));
        if (found !== undefined) selectShowAndFocusSettings(editor, piecesOf(entities, found));
    };

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        <Facts facts={[
            ['Drops into', <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                <RowEntityLink target={row.target} fallback={target_fallback} />
                {row.target.type === 'belt' && <Typography component="span" variant="caption" color="textSecondary">lane {row.target.drop.lane}</Typography>}
            </Box>],
            ['Mines', row.mined_item_name ? <ItemWith item={row.mined_item_name} /> : 'Not selected'],
        ]} />
        {read_rows !== null && <Box>
            <OutputTransferPanel
                summary={summary}
                chests={read_rows.chests}
                inserters={read_rows.inserters}
                belts={read_rows.belts}
                fallback_items={row.mined_item_name ? [row.mined_item_name] : []}
                loading={output_transfers_loading}
                onEditInserter={selectInserter}
            />
        </Box>}
        <Typography variant="caption" color="textSecondary">
            What a mining drill drops into follows from where it stands and faces in the layout.
        </Typography>
    </Box>;
}
