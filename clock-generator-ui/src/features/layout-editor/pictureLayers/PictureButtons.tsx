import type { ReactNode } from 'react';
import { Button } from '@mui/material';
import FitScreen from '@mui/icons-material/FitScreen';
import GpsFixed from '@mui/icons-material/GpsFixed';
import ZoomIn from '@mui/icons-material/ZoomIn';
import { useEditor } from '../editorPart';
import { touchHeight } from '../narrow';

/** A picture narrower than this has room for one word on each button */
const NARROW_PX = 560;

/** Moves the picture to the whole build or the selection, and keeps it there */
export function PictureButtons() {
    const { showWhole, focusSelection, following, setFollowing, selection, picture_size } = useEditor();
    const narrow = picture_size.width < NARROW_PX;
    const button = (label: string, short: string, title: string, icon: ReactNode, onClick: () => void, more: { disabled?: boolean; pressed?: boolean } = {}) => (
        <Button size="small" color="inherit" startIcon={icon} aria-label={label} title={title} aria-pressed={more.pressed} disabled={more.disabled} onClick={onClick}
            sx={{ minWidth: 0, px: 1.25, minHeight: touchHeight(34), textTransform: 'none', whiteSpace: 'nowrap', ...(more.pressed && { bgcolor: 'primary.main', color: 'primary.contrastText', '&:hover': { bgcolor: 'primary.dark' } }) }}>
            {narrow ? short : label}
        </Button>
    );
    return <>
        {button('Whole build', 'Fit', 'Show the whole build and stop following', <FitScreen />, showWhole)}
        {button('Focus selection', 'Focus', 'Show the selection close up. A double click on an entity does it too.', <ZoomIn />, focusSelection, { disabled: selection.size === 0 })}
        {button('Follow selection', 'Follow', 'Show each selection close up', <GpsFixed />, () => setFollowing(!following), { pressed: following })}
    </>;
}
