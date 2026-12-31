import { Box } from '@mui/material';
import type { Viewport } from '@xyflow/react';
import { ConfigFlowDiagram } from '@/components/ConfigFlowDiagram';
import { TOUCH_TARGET_PX } from '@/controls/touchTargetState';
import { useConfigurationActions } from '@/features/configuration';
import { useEditor } from './editorPart';
import { PictureFoot } from './EditorPicture';
import { entitiesOf, selectionOf } from './model/showTarget';
import { NARROW_BELOW } from './narrow';

/** The flow diagram in the place of the picture, to look at and to select in */
export function EditorDiagram({ shown, onLeave }: { /** Where it was left; null before it was first open */ shown: Viewport | null; onLeave: (view: Viewport) => void }) {
    const { entities, selected, select } = useEditor();
    const { selectEntity, openDiagramFullscreen } = useConfigurationActions();
    const selection = selectionOf(selected);
    return <>
        <Box sx={theme => ({
            flex: { xs: '0 0 auto', [NARROW_BELOW]: 1 },
            height: { xs: '40dvh', [NARROW_BELOW]: 'auto' },
            minHeight: { xs: 240, [NARROW_BELOW]: 0 },
            '& > div': { border: 0, borderRadius: 0 },
            [theme.breakpoints.down(NARROW_BELOW)]: {
                '& .react-flow__controls-button': { minWidth: TOUCH_TARGET_PX, minHeight: TOUCH_TARGET_PX },
            },
        })}>
            <ConfigFlowDiagram read_only kept_view={shown} onLeave={onLeave} height="100%" selection={selection} onSelectionChange={next => select(entitiesOf(entities, next))}
                // the large diagram opens with what is selected here
                onRequestFullscreen={() => { selectEntity(selection); openDiagramFullscreen(); }} />
        </Box>
        <PictureFoot />
    </>;
}
