import type { MultiSettingsTab, SettingsTab } from '../editorPart';
import { InserterConnectionsTab, MultiInserterConnectionsTab } from './InserterConnectionsTab';
import { InserterGeneralTab, MultiInserterGeneralTab } from './InserterGeneralTab';

/** Tabs for one selected inserter (General replaces the frame's placeholder). */
export const INSERTER_TABS: readonly SettingsTab[] = [
    { kind: 'inserter', key: 'general', label: 'General', order: 0, content: InserterGeneralTab },
    { kind: 'inserter', key: 'connections', label: 'Connections', order: 1, content: InserterConnectionsTab },
];

/** Tabs for many selected inserters. */
export const MULTI_INSERTER_TABS: readonly MultiSettingsTab[] = [
    { kind: 'inserter', key: 'general', label: 'General', order: 0, content: MultiInserterGeneralTab },
    { kind: 'inserter', key: 'connections', label: 'Connections', order: 1, content: MultiInserterConnectionsTab },
];
