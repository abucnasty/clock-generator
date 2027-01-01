import type { SettingsTab } from '../editorPart';
import { ContainerConnectionsTab } from './ContainerConnectionsTab';
import { ContainerGeneralTab } from './ContainerGeneralTab';

/** Tabs for one selected chest, vehicle, or rocket silo (General replaces the frame's placeholder). */
export const CONTAINER_TABS: readonly SettingsTab[] = [
    { kind: 'chest', key: 'general', label: 'General', order: 0, content: ContainerGeneralTab },
    { kind: 'chest', key: 'connections', label: 'Connections', order: 1, content: ContainerConnectionsTab },
];
