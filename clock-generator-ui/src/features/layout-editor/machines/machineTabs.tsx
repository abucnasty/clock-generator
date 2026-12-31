import type { SettingsTab } from '../editorPart';
import { MachineEffectsTab } from './MachineEffectsTab';
import { MachineGeneralTab } from './MachineGeneralTab';
import { MachineInputsTab, MachineOutputsTab } from './MachineRoutesTabs';

/** The four settings tabs of a crafting machine in order. */
export const MACHINE_TABS: readonly SettingsTab[] = [
    { kind: 'machine', key: 'general', label: 'General', order: 0, content: ({ entity }) => entity.kind === 'machine' ? <MachineGeneralTab entity={entity} /> : null },
    { kind: 'machine', key: 'inputs', label: 'Inputs', order: 1, content: ({ entity }) => entity.kind === 'machine' ? <MachineInputsTab entity={entity} /> : null },
    { kind: 'machine', key: 'outputs', label: 'Outputs', order: 2, content: ({ entity }) => entity.kind === 'machine' ? <MachineOutputsTab entity={entity} /> : null },
    { kind: 'machine', key: 'effects', label: 'Effects', order: 3, content: ({ entity }) => entity.kind === 'machine' ? <MachineEffectsTab entity={entity} /> : null },
];
