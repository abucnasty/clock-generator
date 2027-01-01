import type { EditorPart } from './editorPart';
import { General } from './GeneralTabs';
import type { SettingsKind } from './model/entities';
import { REGISTER_FILTERS } from './registerFilters';

const KINDS: readonly SettingsKind[] = ['machine', 'drill', 'inserter', 'belt', 'chest', 'beacon', 'other'];

/** What the frame itself gives, in the same way as each part does */
export const frame_part: EditorPart = {
    tabs: KINDS.map(kind => ({ kind, key: 'general', label: 'General', order: 0, content: General })),
    register_filters: REGISTER_FILTERS,
};
