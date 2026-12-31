import type { SettingsTab } from '../editorPart';
import { BeltConnectionsTab } from './BeltConnectionsTab';
import { BeltGeneralTab } from './BeltGeneralTab';
import { BeltLanesTab } from './BeltLanesTab';

/** Tabs for one selected belt, underground belt, splitter, or loader (General replaces the frame's placeholder). */
export const BELT_TABS: readonly SettingsTab[] = [
    { kind: 'belt', key: 'general', label: 'General', order: 0, content: BeltGeneralTab },
    { kind: 'belt', key: 'lanes', label: 'Lanes', order: 1, content: BeltLanesTab },
    { kind: 'belt', key: 'connections', label: 'Connections', order: 2, content: BeltConnectionsTab },
];
