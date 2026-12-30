import { Box } from '@mui/material';
import { ConfigFlowDiagram } from '@/components/ConfigFlowDiagram';
import { useConfigurationActions } from '@/features/configuration';
import { useEditor } from './editorPart';
import { PictureFoot } from './EditorPicture';
import { entitiesOf, selectionOf } from './model/showTarget';

/** The flow diagram in the place of the picture, to look at and to select in */
export function EditorDiagram() {
    const { entities, selected, select } = useEditor();
    const { selectEntity, openDiagramFullscreen } = useConfigurationActions();
    const selection = selectionOf(selected);
    return <>
        <Box sx={{ flex: 1, minHeight: 0, '& > div': { border: 0, borderRadius: 0 } }}>
            <ConfigFlowDiagram read_only height="100%" selection={selection} onSelectionChange={next => select(entitiesOf(entities, next))}
                // the large diagram opens with what is selected here
                onRequestFullscreen={() => { selectEntity(selection); openDiagramFullscreen(); }} />
        </Box>
        <PictureFoot />
    </>;
}
