import type { SettingsTab } from '../editorPart';
import { DrillConnectionsTab } from './DrillConnectionsTab';
import { DrillGeneralTab } from './DrillGeneralTab';

/** Tabs for one selected mining drill (General replaces the frame's placeholder). */
export const DRILL_TABS: readonly SettingsTab[] = [
    { kind: 'drill', key: 'general', label: 'General', order: 0, content: DrillGeneralTab },
    { kind: 'drill', key: 'connections', label: 'Connections', order: 1, content: DrillConnectionsTab },
];
