import { Box } from '@mui/material';
import { useEditor } from '../editorPart';
import { LayersMenu } from './LayersMenu';

/** The picture beside the List has no bar above it: its layers and rates are at its corner */
export function ListLayers() {
    if (useEditor().view !== 'list') return null;
    return <Box data-picture-cover="" sx={{ position: 'absolute', top: 8, right: 8, pointerEvents: 'auto', bgcolor: 'background.paper', borderRadius: 1 }}><LayersMenu with_rates /></Box>;
}
