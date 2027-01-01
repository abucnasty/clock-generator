import { Box } from '@mui/material';
import { useEditor } from '../editorPart';
import { LayersMenu } from './LayersMenu';

/** The picture beside the List has no bar above it: its layers and rates are at its corner (moved to the strip when narrow) */
export function ListLayers() {
    const { view, narrow } = useEditor();
    if (view !== 'list' || narrow) return null;
    return <Box data-picture-cover="" sx={{ position: 'absolute', top: 8, right: 8, pointerEvents: 'auto', bgcolor: 'background.paper', borderRadius: 1 }}><LayersMenu with_rates /></Box>;
}
