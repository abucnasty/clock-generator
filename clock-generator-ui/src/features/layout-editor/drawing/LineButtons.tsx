import { Button } from '@mui/material';
import { removeBeltLine, setBeltLine } from 'clock-generator/light';
import { useBuildEditor } from '../editorPart';

const BUTTON = { py: 0.5, px: 1.25, fontSize: 13.5, minHeight: 32, minWidth: 0, whiteSpace: 'nowrap', textTransform: 'none' } as const;

/** What can be done with a whole belt, while one or more of its tiles are all that is selected */
export function LineButtons() {
    const { view, selected, tool, edit } = useBuildEditor();
    if (view === 'diagram' || tool !== null || selected?.kind !== 'belt') return null;
    const { entity_number } = selected;
    return <>
        <Button size="small" color="inherit" sx={BUTTON} onClick={() => edit(setBeltLine(entity_number, { reverse: true }))}>Reverse belt</Button>
        <Button size="small" color="inherit" sx={BUTTON} onClick={() => edit(removeBeltLine(entity_number))}>Remove belt</Button>
    </>;
}
