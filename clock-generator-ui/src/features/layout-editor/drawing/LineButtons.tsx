import type { ReactNode } from 'react';
import { Button } from '@mui/material';
import DeleteOutline from '@mui/icons-material/DeleteOutlineOutlined';
import SwapHoriz from '@mui/icons-material/SwapHoriz';
import { removeBeltLine, setBeltLine, type LayoutEdit } from 'clock-generator/light';
import { useEditor } from '../editorPart';
import { canUseCommand, touchHeight } from '../narrow';

/** A picture narrower than this has no room for the words beside the buttons of the camera */
const NARROW_PX = 800;

/** What can be done with a whole belt, while one or more of its tiles are all that is selected */
export function LineButtons() {
    const { view, narrow: is_narrow, selected, tool, edit, picture_size } = useEditor();
    if (view === 'diagram' || tool !== null || selected?.kind !== 'belt') return null;
    const narrow = !is_narrow && picture_size.width < NARROW_PX;
    const can_reverse = canUseCommand('reverse-belt', is_narrow);
    const button = (label: string, icon: ReactNode, made: LayoutEdit) => (
        <Button size="small" color="inherit" startIcon={narrow ? undefined : icon} aria-label={label} title={label} onClick={() => edit(made)}
            sx={{ order: 1, minWidth: { xs: 40, md: 0 }, px: 1.25, minHeight: touchHeight(34), textTransform: 'none', whiteSpace: 'nowrap' }}>
            {narrow ? icon : label}
        </Button>
    );
    // after the buttons of the camera, which stay where they are
    return <>
        {can_reverse && button('Reverse belt', <SwapHoriz />, setBeltLine(selected.entity_number, { reverse: true }))}
        {button('Remove belt', <DeleteOutline />, removeBeltLine(selected.entity_number))}
    </>;
}
