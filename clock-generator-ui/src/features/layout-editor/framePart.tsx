import type { EditorPart } from './editorPart';
import { General } from './GeneralTabs';
import type { SettingsKind } from './model/entities';
import { FIRST_MACHINES, placeTool } from './placeTool';
import { REGISTER_FILTERS } from './registerFilters';

const KINDS: readonly SettingsKind[] = ['machine', 'drill', 'inserter', 'belt', 'chest', 'beacon', 'other'];

/** What the frame itself gives, in the same way as each part does */
export const frame_part: EditorPart = {
    tabs: KINDS.map(kind => ({ kind, key: 'general', label: 'General', order: 0, content: General })),
    register_filters: REGISTER_FILTERS,
    tools: [...FIRST_MACHINES, placeTool('stack-inserter', 'Stack inserter'), placeTool('steel-chest', 'Steel chest'), placeTool('requester-chest', 'Requester chest')],
};
