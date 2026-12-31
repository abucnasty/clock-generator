import type { SettingsTab } from '../editorPart';
import { BeaconGeneralTab } from './BeaconGeneralTab';

export const BEACON_TABS: readonly SettingsTab[] = [
    { kind: 'beacon', key: 'general', label: 'General', order: 0, content: BeaconGeneralTab },
];
