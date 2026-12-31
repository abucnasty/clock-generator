import type { EditorTool } from '../editorPart';
import { placeTool } from '../placing/placeTool';

/** Beacons group in Add entity. */
export const BEACON_TOOLS: readonly EditorTool[] = [
    placeTool('beacon', { label: 'Beacons', icon: 'beacon' }),
];
