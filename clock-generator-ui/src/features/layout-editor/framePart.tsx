import type { EditorPart } from './editorPart';
import { placeTool } from './placeTool';

/** The machines offered on an empty grid, by the key of their tool */
export const FIRST_MACHINES = [
    placeTool('assembling-machine-3', 'Assembling machine 3'),
    placeTool('electric-furnace', 'Electric furnace'),
    placeTool('foundry', 'Foundry'),
];

/** What the frame itself gives, in the same way as each part does */
export const frame_part: EditorPart = {
    tools: [...FIRST_MACHINES, placeTool('stack-inserter', 'Stack inserter'), placeTool('steel-chest', 'Steel chest')],
};
