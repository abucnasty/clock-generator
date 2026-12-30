import type { EditorPart } from './editorPart';
import { FIRST_MACHINES, placeTool } from './placeTool';
import { REGISTER_FILTERS } from './registerFilters';

/** What the frame itself gives, in the same way as each part does */
export const frame_part: EditorPart = {
    register_filters: REGISTER_FILTERS,
    tools: [...FIRST_MACHINES, placeTool('stack-inserter', 'Stack inserter'), placeTool('steel-chest', 'Steel chest')],
};
