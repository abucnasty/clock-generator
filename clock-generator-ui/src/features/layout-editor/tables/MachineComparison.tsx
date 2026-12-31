import { useMemo } from 'react';
import { Box } from '@mui/material';
import { useBuildEditor } from '../editorPart';
import { listedOf, type EntityOf } from '../model/entities';
import { EntityTable } from './EntityTable';
import { useMachineColumns } from './useMachineColumns';

/** The machines of the register to compare: what goes in and out of each, its speed and its productivity */
export function MachineComparison() {
    const { entities } = useBuildEditor();
    const machines = useMemo(() => listedOf(entities, ['machine']) as EntityOf<'machine'>[], [entities]);
    const { lead, columns } = useMachineColumns(machines, true);
    return <>
        <Box sx={{ px: 1.5, pt: 1, fontSize: 13.5, color: 'text.secondary' }}>Per machine · per copy</Box>
        <EntityTable label="Machines" entities={machines} lead={lead} columns={columns} />
    </>;
}
