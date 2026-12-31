import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { countOf } from '@/utils/undoSnapshot';
import { useBuildEditor } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { UsedForTheClock } from '../OverrideField';
import { InserterEnabledField, InserterFiltersField, InserterHandSizeField, InserterKindSection } from './InserterFields';
import type { InserterEntity } from './inserterState';

const isInserter = (entity: EditorEntity): entity is InserterEntity => entity.kind === 'inserter';

function InserterGeneralBody({ entities }: { entities: readonly InserterEntity[] }) {
    const { facts } = useBuildEditor();
    const is_many = entities.length > 1;
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        {is_many && <Typography variant="body2" color="textSecondary">
            Changes apply to all {countOf(entities.length, 'selected inserter', 'selected inserters')}.
        </Typography>}
        <InserterKindSection entities={entities} />
        <InserterFiltersField entities={entities} />
        <UsedForTheClock>
            <InserterHandSizeField entities={entities} />
            <InserterEnabledField entities={entities} />
        </UsedForTheClock>
    </Box>;
}

/** General settings tab for one selected inserter. */
export function InserterGeneralTab({ entity }: { entity: EditorEntity }) {
    const single = useMemo(() => entity.kind === 'inserter' ? [entity] : null, [entity]);
    return single !== null ? <InserterGeneralBody entities={single} /> : null;
}

/** General settings tab for many selected inserters. */
export function MultiInserterGeneralTab({ entities }: { entities: readonly EditorEntity[] }) {
    const inserters = useMemo(() => entities.filter(isInserter), [entities]);
    return inserters.length > 0 ? <InserterGeneralBody entities={inserters} /> : null;
}
