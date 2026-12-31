import { Box, Typography } from '@mui/material';
import { countOf } from '@/utils/undoSnapshot';
import { useEditor } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { UsedForTheClock } from '../OverrideField';
import { InserterEnabledField, InserterFiltersField, InserterHandSizeField, InserterQualityField, InserterTypeField } from './InserterFields';
import type { InserterEntity } from './inserterState';

const isInserter = (entity: EditorEntity): entity is InserterEntity => entity.kind === 'inserter';

function InserterGeneralBody({ entities }: { entities: readonly InserterEntity[] }) {
    const { facts } = useEditor();
    const is_many = entities.length > 1;
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        {is_many && <Typography variant="body2" color="textSecondary">
            Changes apply to all {countOf(entities.length, 'selected inserter', 'selected inserters')}.
        </Typography>}
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, alignItems: 'start' }}>
            <InserterTypeField entities={entities} />
            <InserterQualityField entities={entities} />
        </Box>
        <InserterFiltersField entities={entities} />
        <UsedForTheClock>
            <InserterHandSizeField entities={entities} />
            <InserterEnabledField entities={entities} />
        </UsedForTheClock>
    </Box>;
}

/** General settings tab for one selected inserter. */
export function InserterGeneralTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'inserter' ? <InserterGeneralBody entities={[entity]} /> : null;
}

/** General settings tab for many selected inserters. */
export function MultiInserterGeneralTab({ entities }: { entities: readonly EditorEntity[] }) {
    const inserters = entities.filter(isInserter);
    return inserters.length > 0 ? <InserterGeneralBody entities={inserters} /> : null;
}
